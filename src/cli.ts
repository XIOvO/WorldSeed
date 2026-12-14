import { createSaveManager } from "./adapters/save-manager.ts";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { boot } from "./host/boot.ts";
import { inventoryCampus, inventoryUpgrade } from "./worlds/inventory-campus.ts";
import { inventoryCommand } from "./adapters/inventory.ts";
import { INVENTORY_V1 } from "./sdk/services/inventory.ts";
import { placeCampus } from "./worlds/place-campus.ts";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { withPiPassageReview } from "./worlds/passage-review.ts";
import { attemptPassage, finishJourney, speakHere } from "./adapters/place-travel.ts";
import { PASSAGES_V1, type PassagesV1 } from "./sdk/services/places.ts";
import { calendarCampus } from "./worlds/calendar-campus.ts";
import { WORLD_CALENDAR_V1, type WorldCalendarV1 } from "./sdk/services/calendar.ts";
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

const worlds = new Map([["inventory-campus", inventoryCampus], ["inventory-upgrade", inventoryUpgrade], ["place-campus", placeCampus], ["calendar-campus", calendarCampus], ["agent-campus", agentCampus], ["village", village],
  ["opening-campus", openingCampus], ["opening-village", openingVillage],
  ["story-campus", withCampusStory(openingCampus)], ["story-campus-late", withCampusStory(lateOpeningCampus)]]);
const managed = process.argv.slice(2).includes("--saves");
const review = process.argv.slice(2).includes("--review");
const mode = process.argv.slice(2).find(arg => arg !== "--saves" && arg !== "--review") ?? "campus";
const base = worlds.get(mode) ?? campus;
if (review && ![placeCampus, inventoryCampus, inventoryUpgrade].includes(base)) {
  console.error("--review 适用于 place-campus、inventory-campus 和 inventory-upgrade。");
  process.exit(1);
}
if (review && !process.env.WORLDSEED_PASSAGE_KEY?.trim()) {
  console.error("启用 --review 需要设置 WORLDSEED_PASSAGE_KEY。");
  process.exit(1);
}
const world = review ? withPiPassageReview(base, { provider: deepseekProvider(), mode: "remote",
  apiKey: process.env.WORLDSEED_PASSAGE_KEY }, process.env.WORLDSEED_PASSAGE_MODEL ?? "deepseek-v4-flash") : base;
const root = join(process.cwd(), "data");
mkdirSync(root, { recursive: true });
const saves = managed ? createSaveManager(join(root, "saves", world.id), world, boot) : undefined;
const input = createInterface({ input: process.stdin, output: process.stdout });
const lines = input[Symbol.asyncIterator]();
function promptInput() {
  if (process.stdin.isTTY) input.prompt();
  else process.stdout.write(input.getPrompt());
}

async function ask(prompt: string) {
  input.setPrompt(prompt);
  promptInput();
  const row = await lines.next();
  return row.done || row.value.trim() === ":quit" ? undefined : row.value.trim();
}

async function run(game: Awaited<ReturnType<typeof boot>>, entering: boolean) {
  const opening = createOpeningSession(game);
  const hasInventory = !!game.service(INVENTORY_V1);
  const passages = game.service<PassagesV1>(PASSAGES_V1);
  const calendar = game.service<WorldCalendarV1>(WORLD_CALENDAR_V1);
  const storyDemo = mode === "story-campus" || mode === "story-campus-late" ? game.service<StoryV1>(STORY_V1) : undefined;

  function syncStoryDemo() {
    if (!storyDemo) return;
    const result = runStory(game, new AbortController().signal);
    if (result?.failure) console.log("剧情结算暂未完成，可用 story 补跑。");
  }

  if (entering && opening) {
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
  if (entering) syncStoryDemo();
  if (entering) console.log(`World Seed / ${world.id} — 命令：move 地点、talk 角色 内容、look、history、quit（自动保存）`);
  if (entering && review) console.log("非开放时段会请求 DeepSeek 判断本次行动。用 move 地点 行动说明，可用 @编号 引用随身物品。");
  if (entering && hasInventory) console.log("输入 items 查看随身物品、附近物品、可借物品和操作。");
  if (entering && calendar) console.log("日历演示可用 calendar、calendar YYYY-MM-DD、wait 秒。");
  if (entering && storyDemo) console.log("剧情演示：wait 秒、story（查看原创样例节点）");
  if (entering && !passages && game.service<TurnV1>(TURN_V1)) console.log("群聊：group 内容；指定角色：talk 角色 内容");
  const show = () => {
    const actors = game.service<DialogueV1>(DIALOGUE_V1)?.available();
    if (!passages) return console.log(game.service<LocationV1>(LOCATION_V1)?.view(), "在场角色：", actors);
    const here = passages.current();
    if (!here) return console.log("行程尚未结束，输入 continue 继续前往目的地。");
    console.log(here.date, here.time, here.zone, "·", here.id, here.status === "open" ? "开放中" : "非常规开放时段，可离开");
    console.log(here.description, "在场角色", actors?.join("、") || "无");
    for (const { destination, seconds, arrival, allowed } of passages.paths()) {
      const state = allowed ? (arrival.status === "open" ? "可通行" : "仅可离场") : review ? "需情境判断" : "非常规开放时段";
      const date = arrival.date !== here.date ? arrival.date + " " : "";
      console.log(destination, seconds + "秒", date + arrival.time + "抵达", state, arrival.hours ?? "当日不开放");
    }
  };
  if (entering) {
    if (saves) console.log("存档命令：save 名称、saves、load 存档号、resume 进度号、new 名称");
    show();
  }
  input.setPrompt("> "); promptInput();
  for (let row = await lines.next(); !row.done; row = await lines.next()) {
    const raw = row.value;
    const line = raw.trim();
    if (line === "quit") break;
    if (saves && /^(save|saves|load|resume|new)(?:\s|$)/.test(line)) return line;
    if (line === "look") { show(); promptInput(); continue; }
    if (line === "history") { console.log(game.service<DialogueV1>(DIALOGUE_V1)?.history() ?? []); promptInput(); continue; }
    const [verb, target, ...rest] = line.split(/\s+/);
    try {
      if (storyDemo && verb === "story") {
        syncStoryDemo();
        for (const { id } of campusStoryNodes) console.log(id, storyDemo.status(id) ?? "pending");
        promptInput();
        continue;
      }
      if (hasInventory && passages?.current()) {
        const reply = await inventoryCommand(game, verb, target, rest);
        if (reply !== undefined) { console.log(reply); promptInput(); continue; }
      }
      if (passages && !passages.current()) {
        if (verb === "continue") await finishJourney(game);
        show();
      } else if (calendar && verb === "calendar") {
        if (rest.length) throw Error("请输入 calendar 或 calendar YYYY-MM-DD。");
        const day = target ? calendar.on(target) : calendar.today();
        console.log(day.date, "周" + "日一二三四五六"[day.weekday], day.label);
        for (const plan of day.activities) console.log("计划", plan.time, plan.title);
      } else if ((storyDemo || calendar) && verb === "wait") {
        if (!/^\d{1,5}$/.test(target ?? "") || rest.length) throw Error("请输入等待秒数。");
        game.execute({ id: randomUUID(), type: "clock.advance", payload: { seconds: Number(target) } });
        const now = game.service<WorldClockV1>(WORLD_CLOCK_V1)!.view();
        if (passages) show();
        else console.log(`${now.date} ${now.time}`);
      } else if (passages && verb === "move") {
        if (!target || !passages.paths().some(p => p.destination === target)) throw Error("没有直达路线，输入 look 查看相邻地点。");
        const verdict = await attemptPassage(game, target, rest.join(" "));
        if (verdict.reason) {
          const label = verdict.decision === "allow" ? "本次可进入" : verdict.decision === "deny" ? "本次未获准进入" : "需要确认";
          console.log(label, "·", verdict.reason);
        }
        if (verdict.decision === "allow") {
          await finishJourney(game);
          show();
        }
      } else if (passages && (verb === "talk" || verb === "group")) {
        const actors = game.service<DialogueV1>(DIALOGUE_V1)!.available();
        const actor = verb === "group" ? (actors.length === 1 ? actors[0] : undefined) : target;
        if (!actor || !actors.includes(actor)) throw Error("请用 talk 指定在场角色。");
        const words = verb === "group" ? [target, ...rest].join(" ") : rest.join(" ");
        if (!words.trim()) throw Error("请输入交谈内容。");
        const { receipt } = await speakHere(game, actor, words);
        console.log(receipt.events.find(event => event.type === "talk.spoke")?.payload);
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
    promptInput();
  }
}

async function playManaged(manager: NonNullable<typeof saves>) {
  function list() {
    for (const entry of manager.list()) {
      const marker = manager.current()?.number === entry.number ? "*" : " ";
      const kind = entry.kind === "branch" ? "进度" : "存档";
      const from = entry.parent === null ? "" : " · 来自 #" + entry.parent;
      console.log(`${marker} #${entry.number} ${kind} ${entry.label}${from} · ${entry.createdAt}`);
    }
  }
  let entering = true;
  if (manager.last() === undefined) await manager.newGame("初始进度");
  else {
    try { await manager.resume(); }
    catch { console.log("上次进度无法打开，原文件已保留。请选择其他进度或存档。"); list(); }
  }
  for (;;) {
    const command = manager.current() ? await manager.use(game => run(game, entering))
      : await ask("resume 进度号、load 存档号、new 名称或 quit > ");
    if (command === undefined || command === "quit") return;
    const [verb, ...parts] = command.split(/\s+/);
    const arg = parts.join(" ");
    entering = false;
    try {
      if (verb === "saves") list();
      else if (verb === "save") {
        const saved = await manager.save(arg);
        console.log(`已保存 #${saved.number} ${saved.label}`);
      } else if (verb === "new" || verb === "load" || verb === "resume") {
        if (verb !== "new" && !/^[1-9]\d*$/.test(arg)) throw Error("请输入列表中的编号");
        const branch = verb === "new" ? await manager.newGame(arg)
          : verb === "load" ? await manager.load(Number(arg)) : await manager.resume(Number(arg));
        console.log(`当前进度 #${branch.number} ${branch.label}`);
        entering = true;
      } else console.log("请使用 saves 查看列表");
    } catch (error) {
      const reason = error instanceof Error ? error.message : "save_failed";
      const messages: Record<string, string> = {
        save_not_found: "编号或类型不对。用 saves 查看列表，load 读取存档，resume 继续进度。",
        save_number_invalid: "请输入列表中的编号。",
        save_label_invalid: "请填写 1 到 100 个字符的名称。",
        save_session_required: "请先选择进度或新开一局。",
        composition_incompatible: "游戏配置与存档不匹配，请使用保存时的配置。",
        save_switched_previous_cleanup_failed: "已切换进度，但旧进度未能正常关闭。请退出后重新启动。",
      };
      console.log(messages[reason] ?? `存档操作失败（${reason}）。`);
    }
  }
}

try {
  if (saves) await playManaged(saves);
  else {
    const game = await boot(world, join(root, `${world.id}.sqlite`));
    try { await run(game, true); } finally { await game.close(); }
  }
} finally { input.close(); await saves?.close(); }
