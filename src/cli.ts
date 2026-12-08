import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { boot } from "./host/boot.ts";
import { campus, village } from "./worlds/profiles.ts";
import { agentCampus } from "./worlds/agent-campus.ts";
import { runTurn } from "./adapters/turn.ts";
import { TURN_V1, type TurnV1 } from "./sdk/services/turn.ts";
import { LOCATION_V1, type LocationV1 } from "./sdk/services/location.ts";
import { DIALOGUE_V1, type DialogueV1 } from "./sdk/services/dialogue.ts";

const world = process.argv[2] === "agent-campus" ? agentCampus : process.argv[2] === "village" ? village : campus;
const root = join(process.cwd(), "data");
mkdirSync(root, { recursive: true });
const game = await boot(world, join(root, `${world.id}.sqlite`));
const input = createInterface({ input: process.stdin, output: process.stdout });
try {
  console.log(`World Seed / ${world.id} — 命令：move 地点、talk 角色 内容、look、history、quit（自动保存）`);
  if (game.service<TurnV1>(TURN_V1)) console.log("群聊：group 内容；指定角色：talk 角色 内容");
  const show = () => console.log(game.service<LocationV1>(LOCATION_V1)?.view(), "在场角色：", game.service<DialogueV1>(DIALOGUE_V1)?.available());
  show();
  input.setPrompt("> "); input.prompt();
  for await (const raw of input) {
    const line = raw.trim();
    if (line === "quit") break;
    if (line === "look") { show(); input.prompt(); continue; }
    if (line === "history") { console.log(game.service<DialogueV1>(DIALOGUE_V1)?.history() ?? []); input.prompt(); continue; }
    const [verb, target, ...rest] = line.split(/\s+/);
    try {
      if (verb === "move") { game.execute({ id: randomUUID(), type: "move.go", payload: { destination: target ?? "" } }); show(); }
      else if ((verb === "talk" || verb === "group") && game.service<TurnV1>(TURN_V1)) {
        const actors = verb === "group" ? game.service<DialogueV1>(DIALOGUE_V1)!.available() : [target ?? ""];
        const result = await runTurn(game, game.service<TurnV1>(TURN_V1)!, { id: randomUUID(), actors, text: verb === "group" ? [target, ...rest].join(" ") : rest.join(" ") });
        for (const receipt of result.receipts) console.log(receipt.events[0].payload);
        if (result.failure) console.log(result.failure);
      } else if (verb === "talk") {
        const receipt = game.execute({ id: randomUUID(), type: "talk.say", payload: { character: target ?? "", text: rest.join(" ") } });
        console.log(receipt.events[0].payload);
      } else console.log("未知命令");
    } catch (error) { console.log(error instanceof Error ? error.message : "action_failed"); }
    input.prompt();
  }
} finally { input.close(); await game.close(); }
