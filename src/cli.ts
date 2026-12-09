import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { boot } from "./host/boot.ts";
import { campus, village } from "./worlds/profiles.ts";
import { agentCampus } from "./worlds/agent-campus.ts";
import { lateOpeningCampus, openingCampus, openingVillage } from "./worlds/opening-world.ts";
import { campusStoryNodes, withCampusStory } from "./worlds/story-world.ts";
import { createOpeningSession } from "./adapters/opening.ts";
import { runStory } from "./adapters/story.ts";
import { runTurn } from "./adapters/turn.ts";
import { TURN_V1, type TurnV1 } from "./sdk/services/turn.ts";
import { LOCATION_V1, type LocationV1 } from "./sdk/services/location.ts";
import { DIALOGUE_V1, type DialogueV1 } from "./sdk/services/dialogue.ts";
import { STORY_V1, type StoryV1 } from "./sdk/services/story.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "./sdk/services/world-clock.ts";

const worlds = new Map([["agent-campus", agentCampus], ["village", village],
  ["opening-campus", openingCampus], ["opening-village", openingVillage],
  ["story-campus", withCampusStory(openingCampus)], ["story-campus-late", withCampusStory(lateOpeningCampus)]]);
const mode = process.argv[2];
const world = worlds.get(mode) ?? campus;
const root = join(process.cwd(), "data");
mkdirSync(root, { recursive: true });
const game = await boot(world, join(root, `${world.id}.sqlite`));
const input = createInterface({ input: process.stdin, output: process.stdout });
const lines = input[Symbol.asyncIterator]();
const opening = createOpeningSession(game);
const storyDemo = mode === "story-campus" || mode === "story-campus-late" ? game.service<StoryV1>(STORY_V1) : undefined;

function syncStoryDemo() {
  if (!storyDemo) return;
  const result = runStory(game, new AbortController().signal);
  if (result?.failure) console.log("剧情结算暂未完成，可用 story 补跑。");
}

async function ask(prompt: string) {
  input.setPrompt(prompt);
  input.prompt();
  const row = await lines.next();
  return row.done || row.value.trim() === ":quit" ? undefined : row.value.trim();
}

async function run() {
  if (opening) {
    const form = opening.form();
    while (!opening.current()) {
      console.log(`\n${form.title}（输入 :quit 可退出）`);
      const answers: Record<string, string> = Object.create(null);
      for (const field of form.fields) {
        if (field.visibleWhen && !Object.entries(field.visibleWhen).every(([id, value]) => answers[id] === value)) continue;
        if (field.kind === "text") {
          const value = await ask(`${field.label} > `);
          if (value === undefined) return;
          answers[field.id] = value;
        } else {
          console.log(field.options.map((option, index) => `${index + 1}. ${option.label}`).join("  "));
          while (true) {
            const raw = await ask(`${field.label} > `);
            if (raw === undefined) return;
            const option = /^\d+$/.test(raw) ? field.options[Number(raw) - 1] : undefined;
            if (!option) { console.log("请输入选项编号。"); continue; }
            answers[field.id] = option.id;
            break;
          }
        }
      }
      try {
        const preview = opening.preview(answers);
        for (const field of form.fields) {
          const value = preview.answers[field.id];
          if (value !== undefined) console.log(field.label, field.kind === "choice" ? field.options.find(option => option.id === value)?.label : value);
        }
        console.log("起始地点", preview.location);
        const decision = await ask("输入 y 确认开局，其他输入返回表单 > ");
        if (decision === undefined) return;
        if (/^y$/i.test(decision)) opening.confirm(answers);
      } catch (error) { console.log(error instanceof Error ? error.message : "opening_failed"); }
    }
    const saved = opening.current()!;
    console.log(`开局 ${saved.date} ${saved.time} · ${saved.location}`);
  }
  syncStoryDemo();
  console.log(`World Seed / ${world.id} — 命令：move 地点、talk 角色 内容、look、history、quit（自动保存）`);
  if (storyDemo) console.log("剧情演示：wait 秒、story（查看原创样例节点）");
  if (game.service<TurnV1>(TURN_V1)) console.log("群聊：group 内容；指定角色：talk 角色 内容");
  const show = () => console.log(game.service<LocationV1>(LOCATION_V1)?.view(), "在场角色：", game.service<DialogueV1>(DIALOGUE_V1)?.available());
  show();
  input.setPrompt("> "); input.prompt();
  for (let row = await lines.next(); !row.done; row = await lines.next()) {
    const raw = row.value;
    const line = raw.trim();
    if (line === "quit") break;
    if (line === "look") { show(); input.prompt(); continue; }
    if (line === "history") { console.log(game.service<DialogueV1>(DIALOGUE_V1)?.history() ?? []); input.prompt(); continue; }
    const [verb, target, ...rest] = line.split(/\s+/);
    try {
      if (storyDemo && verb === "story") {
        syncStoryDemo();
        for (const { id } of campusStoryNodes) console.log(id, storyDemo.status(id) ?? "pending");
        input.prompt();
        continue;
      }
      if (storyDemo && verb === "wait") {
        if (!/^\d{1,5}$/.test(target ?? "") || rest.length) throw Error("请输入等待秒数。");
        game.execute({ id: randomUUID(), type: "clock.advance", payload: { seconds: Number(target) } });
        const now = game.service<WorldClockV1>(WORLD_CLOCK_V1)!.view();
        console.log(`${now.date} ${now.time}`);
      } else if (verb === "move") { game.execute({ id: randomUUID(), type: "move.go", payload: { destination: target ?? "" } }); show(); }
      else if ((verb === "talk" || verb === "group") && game.service<TurnV1>(TURN_V1)) {
        const actors = verb === "group" ? game.service<DialogueV1>(DIALOGUE_V1)!.available() : [target ?? ""];
        const result = await runTurn(game, game.service<TurnV1>(TURN_V1)!, { id: randomUUID(), actors, text: verb === "group" ? [target, ...rest].join(" ") : rest.join(" ") });
        for (const receipt of result.receipts) console.log(receipt.events[0].payload);
        if (result.failure) console.log(result.failure);
      } else if (verb === "talk") {
        const receipt = game.execute({ id: randomUUID(), type: "talk.say", payload: { character: target ?? "", text: rest.join(" ") } });
        console.log(receipt.events[0].payload);
      } else console.log("未知命令");
      syncStoryDemo();
    } catch (error) { console.log(error instanceof Error ? error.message : "action_failed"); }
    input.prompt();
  }
}

try { await run(); }
finally { input.close(); await game.close(); }
