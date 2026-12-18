import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "./host/boot.ts";
import { runDailyMemoryTurn, endMemoryDay } from "./adapters/daily-memory.ts";
import { createModelAccess } from "./adapters/model-access.ts";
import { recallCampus } from "./worlds/recall-campus.ts";
import { DAILY_MEMORY_V2, type DailyMemoryV2 } from "./sdk/services/daily-memory.ts";
import { TURN_V1, type TurnV1 } from "./sdk/services/turn.ts";

/** Synthetic offline example. Both clients run through the ordinary Pi request/response boundary. */
export async function runSummaryDemo() {
  const chat = fauxProvider({ provider: "scene-demo", models: [{ id: "dialogue" }], tokensPerSecond: 100000 });
  const writer = fauxProvider({ provider: "summary-demo", models: [{ id: "diary" }], tokensPerSecond: 100000 });
  const access = createModelAccess({
    providers: { scene: { provider: chat.provider, mode: "offline" }, notes: { provider: writer.provider, mode: "offline" } },
    models: { main: { provider: "scene", model: "dialogue" }, compact: { provider: "notes", model: "diary" } },
    defaultModel: "main", tasks: { summary: "compact" },
  });
  const host = await boot(recallCampus(access.character(), access.summary("dialogue")));
  try {
    const lines = [
      ["小学那次下雨，我好像忘带伞了。", "我记得你把伞借给我了。"],
      ["我后来从门卫室借了一把。", "原来是这样，我一直以为你淋雨回去了。"],
      ["不过我没说过以后每天都会带伞。", "那一句也许是我记混了。"],
    ];
    chat.setResponses(lines.map(([, text]) => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text } }))));
    const turn = host.service<TurnV1>(TURN_V1)!;
    for (const [index, [text]] of lines.entries()) {
      const r = await runDailyMemoryTurn(host, turn, { id: "conversation-" + index, actors: ["同桌"], text });
      if (r.turn.failure) throw Error("demo_turn_failed");
    }
    const seen: string[] = [];
    writer.setResponses([0, 1].map(() => context => {
      const { actorId, evidence } = JSON.parse(String(context.messages[0].content));
      seen.push(actorId);
      const entry = (basis: string, content: string, indices: number[]) => ({
        basis, content, digest: content, importance: 0.8, emotions: [], cues: ["雨伞", "借伞"],
        evidenceIds: indices.map(i => evidence[i].id),
      });
      return fauxAssistantMessage(JSON.stringify({ entries: [
        entry("recollection", "玩家说小学有次下雨好像忘带伞了。", [0]),
        entry("recollection", actorId === "同桌" ? "我记得玩家曾借伞给我。" : "我听到同桌回忆玩家曾借伞给同桌。", [1]),
        entry("supplement", "玩家补充说后来从门卫室借了一把。", [2]),
        entry("disagreement", "同桌原以为玩家淋雨回去，玩家说借到了伞。", [2, 3]),
        entry("denial", "玩家否认承诺过每天带伞。", [4]),
      ] }));
    }));
    const result = await endMemoryDay(host, "close-day");
    if (result.memory.failures.length) throw Error("demo_summary_failed");
    const days = host.service<DailyMemoryV2>(DAILY_MEMORY_V2)!;
    return { usage: access.usage(), chatCalls: chat.state.callCount, summaryCalls: writer.state.callCount,
      diaries: seen.map(id => days.read(id)[0]), history: host.history().map(e => e.type) };
  } finally { await host.close(); }
}

if (import.meta.main) {
  const result = await runSummaryDemo();
  console.log("离线模拟，角色回复次数", result.chatCalls, "跨日总结次数", result.summaryCalls);
  console.table(result.usage.tasks);
  for (const diary of result.diaries) console.log(diary.actorId, "第", diary.day, "天\n" + diary.summary);
}
