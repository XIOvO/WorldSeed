import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { boot } from "./host/boot.ts";
import { endMemoryDay, runDailyMemoryTurn } from "./adapters/daily-memory.ts";
import { catchUpEvidence } from "./adapters/evidence.ts";
import { playerActionInterpreter } from "./plugins/player-action-interpreter/index.ts";
import { PLAYER_ACTION_INTERPRETER_V1, type PlayerActionInterpreterV1 } from "./sdk/services/player-action.ts";
import { DECISION_USAGE_V1, type DecisionUsageV1 } from "./sdk/services/decision-gateway.ts";
import { withJevDecisions } from "./adapters/rerank-world.ts";
import { recallCampus } from "./worlds/recall-campus.ts";
import { piDecision } from "./plugins/decision-pi/index.ts";
import type { JevBinding } from "./plugins/typed-decision-jev/index.ts";
import type { PluginModule } from "./sdk/index.ts";
import { DAILY_GENERATOR_V2, type DailyGeneratorV2 } from "./sdk/services/daily-memory.ts";
import { TURN_V1, type TurnV1 } from "./sdk/services/turn.ts";
import { RECALL_CONTEXT_V1 } from "./sdk/services/recall.ts";

const actor = "同桌", line = "读书会的表单做好了吗？";
const memories = ["读书会的表单设计比赛取消了。", "我答应帮读书会做一份新成员登记表。"];
const generator: PluginModule = {
  id: "demo-daily", version: "1", inject: [], provides: [DAILY_GENERATOR_V2], apply(ctx) {
    ctx.provide(DAILY_GENERATOR_V2, { fits: () => true, async generate(b) {
      const entries = b.evidence.filter(e => e.speaker.kind === "player").map(e => ({
        content: e.text, importance: e.text === memories[0] ? 0.95 : 0.5, emotions: [], cues: ["读书会"], evidenceIds: [e.id],
      }));
      return { entries, summary: "昨天的社团活动。" };
    } } satisfies DailyGeneratorV2);
  },
};

const offline: typeof fetch = async (_, init) => {
  const { model, state, questions } = JSON.parse(String(init?.body));
  if (questions.action) {
    const answers = Object.fromEntries(Object.entries(questions as Record<string, {type: "noul" | "choice"; criteria?: Record<string,string>}>).map(([key, q]) => {
      if (q.type === "noul") return [key, { type: "noul", noul: key === "speech" ? 1 : 0 }];
      const probabilities = Object.fromEntries(Object.keys(q.criteria ?? {}).map(k => [k, k === "none" ? 1 : 0]));
      return [key, { type: "choice", choice: "none", confidence: 1, probabilities }];
    }));
    return Response.json({ model, answers, usage: { input_tokens: 0, output_tokens: 0 } });
  }
  const answers = Object.fromEntries(Object.entries(state.candidates).map(([key, text]) =>
    [key, { type: "score", score: text === memories[1] ? 2 : 0, confidence: 1 }]));
  return Response.json({ model, answers, usage: { input_tokens: 0, output_tokens: 0 } });
};

/** Disposable campus with a fixed public scene and two exportable sample memories. */
export async function demo(binding: JevBinding = { supplier: "typesafe", apiKey: "offline", transport: offline }, shared = false) {
  const faux = fauxProvider({ provider: "recall-demo", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const decision = { module: piDecision({ provider: faux.provider, mode: "offline" }, true, false, false, "rerank"),
    config: { provider: faux.provider.id, mode: "offline", model: "fixture" } };
  const base = recallCampus(decision, { module: generator, config: null });
  let status = "skipped", prompt = "";
  const world = shared ? { ...base, plugins: [...base.plugins, { module: playerActionInterpreter, config: null }] } : base;
  const scene = { location: "教室", exits: ["图书馆"], visibleCharacters: [actor], recentDialogue: [] };
  const host = await boot(withJevDecisions(world, binding, {
    memory: {
      allow: (id, item) => id === actor && (item.kind === "query" ? item.text === line : memories.includes(item.text)),
      observe: value => { status = value; }, maxCalls: 1, timeoutMs: 5000,
    },
    intent: shared ? {
      allow: request => JSON.stringify(request.state) === JSON.stringify({ input: line, ...scene }),
      maxCalls: 1, timeoutMs: 5000,
    } : undefined,
    limits: { maxCalls: shared ? 2 : 1 },
  }));
  const usage = () => host.service<DecisionUsageV1>(DECISION_USAGE_V1)!.snapshot();
  try {
    const say = (id: string, text: string, character = actor) => host.execute({ id, type: "talk.say", payload: { character, text } });
    memories.forEach((text, i) => say("day-one-" + i, text));
    host.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } });
    say("private", "读书会的表单密码只告诉管理员。", "管理员");
    await endMemoryDay(host, "end");
    host.execute({ id: "back", type: "move.go", payload: { destination: "教室" } });
    say("today", "今天放学再见。");
    catchUpEvidence(host);
    const intent = shared ? await host.service<PlayerActionInterpreterV1>(PLAYER_ACTION_INTERPRETER_V1)!.interpret(line, scene) : undefined;
    if (intent && intent.kind !== "dialogue")
      return { status: "stopped", line, rows: [], intent: intent.kind, usage: usage() };
    faux.setResponses([r => {
      prompt = String(r.messages[0].content);
      return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "我想一想。" } }));
    }]);
    const turn = await runDailyMemoryTurn(host, host.service<TurnV1>(TURN_V1)!, { id: "demo-turn", actors: [actor], text: line });
    if (turn.turn.failure || !prompt) throw Error("demo_turn_failed");
    const rows = prompt.trim().split("\n").map(s => JSON.parse(s)).filter(r => r.source === RECALL_CONTEXT_V1).map(r => JSON.parse(r.text));
    return { status, line, rows, intent: intent?.kind, usage: usage() };
  } finally { await host.close(); }
}

if (import.meta.main) try {
  const args = process.argv.slice(2), live = args.includes("--live"), shared = args.includes("--shared");
  if (args.some(a => a !== "--live" && a !== "--shared") || new Set(args).size !== args.length) throw Error("invalid_arguments");
  const result = await demo(live ? { supplier: "typesafe", apiKey: process.env.TYPESAFE_API_KEY ?? "" } : undefined, shared);
  if (shared) {
    console.log("玩家意图", result.intent);
    for (const [task, row] of Object.entries(result.usage.tasks))
      console.log(task, "请求", row.dispatched, "成功", row.succeeded, "输入", row.inputTokens, "输出", row.outputTokens, "耗时", row.totalMs, "ms", result.usage.lastErrors[task] ?? "");
    const { estimatedNanoUsd, uncertainNanoUsd } = result.usage.total;
    console.log("估计费用 USD", estimatedNanoUsd / 1e9, "未确认预留 USD", uncertainNanoUsd / 1e9);
  }
  console.log(live ? "Jev 真实请求" : "本地模拟评分", result.status, result.line);
  for (const row of result.rows) console.log(row.memoryKind, row.content);
  if (result.status === "stopped") { console.error("未确认为对话，已停止。"); process.exitCode = 1; }
  else if (result.status !== "ranked") { console.error("对话已沿用原排序。"); process.exitCode = 1; }
} catch {
  console.error("演示未完成，请检查运行环境、参数和真实模式所需的密钥。");
  process.exitCode = 1;
}
