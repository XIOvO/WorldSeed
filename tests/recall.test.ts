import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { recallCampus } from "../src/worlds/recall-campus.ts";
import { dailyMemoryCampus } from "../src/worlds/daily-memory-campus.ts";
import { endMemoryDay, runDailyMemoryTurn, openDailyMemoryWorld } from "../src/adapters/daily-memory.ts";
import { catchUpEvidence } from "../src/adapters/evidence.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { DAILY_GENERATOR_V2, type DailyGeneratorV2 } from "../src/sdk/services/daily-memory.ts";
import { DECISION_V1, TURN_V1, type DecisionV1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { LEXICAL_SOURCE_V1, RETRIEVAL_V1, RECALL_CONTEXT_V1, type CandidateSourceV1, type RetrievalV1, type RecallQuery } from "../src/sdk/services/recall.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";

const rule: PluginModule = { id: "recall-rule", version: "1", inject: [], provides: [DECISION_V1], apply(ctx) { ctx.provide(DECISION_V1, { async decide() { return { capability: "dialogue.speak.v1", args: { text: "好的。" } }; } } satisfies DecisionV1); } };
const generator: PluginModule = { id: "recall-generator", version: "1", inject: [], provides: [DAILY_GENERATOR_V2], apply(ctx) { ctx.provide(DAILY_GENERATOR_V2, { fits: () => true, async generate(b) {
  const entries = b.evidence.filter(e => e.speaker.kind === "player").map(e => ({ content: e.text, importance: 0.7, emotions: [], cues: ["数学", "推理小说", "书签"].filter(c => e.text.includes(c)), evidenceIds: [e.id] }));
  return { entries, summary: entries.map(e => e.content).join("；") };
} } satisfies DailyGeneratorV2); } };
const binding = { module: rule, config: null }, memory = { module: generator, config: null };
const talk = (id: string, text: string, character = "同桌") => ({ id, type: "talk.say", payload: { character, text } });
const query = (text: string, extra: Partial<RecallQuery> = {}): RecallQuery => ({ actorId: "同桌", text, location: "教室", visibleCharacterIds: ["同桌", "班长"], ...extra });
const retrieve = (h: Awaited<ReturnType<typeof boot>>) => h.service<RetrievalV1>(RETRIEVAL_V1)!;
async function seed(h: Awaited<ReturnType<typeof boot>>) {
  h.execute(talk("one", "我答应明天一起复习数学。"));
  h.execute(talk("two", "我喜欢推理小说。"));
  h.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } });
  h.execute(talk("private", "秘密书签密码琥珀", "管理员"));
  await endMemoryDay(h, "first-day");
  h.execute({ id: "move-back", type: "move.go", payload: { destination: "教室" } });
  h.execute(talk("three", "图画颜料用完了。"));
  await endMemoryDay(h, "second-day");
}

test("recall selects individual entries, explicit diary and day filters; read-only and private", async () => {
  const h = await boot(recallCampus(binding, memory));
  try {
    await seed(h);
    const r = retrieve(h), before = h.history();
    const hit = r.recall(query("数学"));
    assert.equal(hit.length, 1); assert.equal(hit[0].document.kind, "entry"); assert.equal(hit[0].document.day, 1);
    assert.match(hit[0].document.content, /数学/); assert.doesNotMatch(hit[0].document.content, /推理小说/);
    assert.deepEqual(r.recall(query("数学", { day: 2 })), []);
    const diary = r.recall(query("第1日发生了什么", { day: 1, overview: true }));
    assert.equal(diary.length, 1); assert.equal(diary[0].document.kind, "diary"); assert.match(diary[0].document.content, /推理小说/);
    assert.deepEqual(r.recall(query("秘密书签密码琥珀")), []);
    assert.ok(r.recall(query("秘密书签密码琥珀", { actorId: "管理员" })).some(x => x.document.content.includes("琥珀")));
    assert.deepEqual(r.recall(query("无关火箭燃料")), []);
    assert.deepEqual(r.recall(query("数学", { actorId: "unknown" })), []);
    assert.deepEqual(h.history(), before);
    assert.deepEqual(r.recall(query("数学")), hit);
  } finally { await h.close(); }
});

test("actual Pi decision receives retrieved L1 and today's evidence as dynamic actor context", async () => {
  const faux = fauxProvider({ provider: "recall-test-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses([context => {
    const msg = context.messages[0]; assert.equal(msg.role, "user");
    const rows = (msg.content as string).trim().split("\n").map(t => JSON.parse(t));
    const recalls = rows.filter(r => r.source === RECALL_CONTEXT_V1);
    assert.ok(recalls.length > 0); assert.ok(recalls.every(r => r.audience.actorId === "同桌" && r.stability === "dynamic"));
    const recalled = recalls.map(r => JSON.parse(r.text));
    assert.ok(recalled.some(r => r.memoryKind === "entry" && r.content.includes("数学")));
    assert.ok(recalled.some(r => r.memoryKind === "evidence" && r.content.includes("今日新约定")));
    assert.ok(!recalled.some(r => r.content.includes("琥珀") || r.memoryKind === "diary"));
    return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "我记得数学复习的约定。" } }));
  }]);
  const decision = { module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, mode: "offline", model: "fixture" } };
  const h = await boot(recallCampus(decision, memory));
  try {
    await seed(h);
    h.execute(talk("today", "今日新约定：下课见。")); catchUpEvidence(h);
    const result = await runDailyMemoryTurn(h, h.service<TurnV1>(TURN_V1)!, { id: "recall-turn", actors: ["同桌"], text: "数学复习还记得吗？" });
    assert.equal(result.turn.failure, undefined); assert.equal(faux.state.callCount, 1);
    assert.ok(h.history().some(e => e.type === "talk.spoke" && JSON.stringify(e.payload).includes("我记得数学复习的约定")));
    const ctx = h.service<ContextSourceV1>(RECALL_CONTEXT_V1)!;
    assert.deepEqual(ctx.read({ scope: "public" }), []);
    const date = ctx.read({ scope: "actor", actorId: "同桌", playerText: "第1日发生了什么", location: "教室", visibleCharacterIds: ["同桌"] });
    assert.equal(date.length, 1); assert.equal(JSON.parse(date[0].text).memoryKind, "diary");
  } finally { await h.close(); }
});

test("replacement source returns IDs only, invalid IDs fail closed, and old combination can omit retrieval", async () => {
  let invalid = false;
  const replacement: PluginModule = { id: "alternate-recall", version: "2.0", inject: [], provides: [LEXICAL_SOURCE_V1], apply(ctx) { ctx.provide(LEXICAL_SOURCE_V1, { rank(_q, docs) {
    if (invalid) return [{ id: "foreign", relevance: 1 }];
    return docs.filter(d => d.content.includes("推理小说")).map(d => ({ id: d.id, relevance: 0.9 }));
  } } satisfies CandidateSourceV1); } };
  const h = await boot(recallCampus(binding, memory, replacement));
  try {
    await seed(h);
    assert.ok(retrieve(h).recall(query("文学")).some(x => x.document.content.includes("推理小说")));
    const before = h.history(); invalid = true;
    assert.throws(() => retrieve(h).recall(query("文学")), /recall_candidate_invalid/);
    assert.deepEqual(h.history(), before);
  } finally { await h.close(); }
  const old = await boot(dailyMemoryCampus(binding, memory));
  try { assert.equal(old.service(RETRIEVAL_V1), undefined); old.execute(talk("base", "普通对话")); } finally { await old.close(); }
});

test("SQLite reopens the same retrieval results; pending backlog is never assigned an invented date", async () => {
  const profile = recallCampus(binding, memory), dir = mkdtempSync(join(tmpdir(), "recall-")), path = join(dir, "world.sqlite");
  try {
    const h = await boot(profile, path); let expected: unknown;
    try { await seed(h); expected = retrieve(h).recall(query("数学")); }
    finally { await h.close(); }
    const { host } = await openDailyMemoryWorld(profile, path);
    try {
      assert.deepEqual(retrieve(host).recall(query("数学")), expected);
      host.execute(talk("pending", "尚未整理的蓝色风铃")); catchUpEvidence(host);
      host.execute({ id: "close-without-consolidation", type: "clock.next-day", payload: null });
      const hits = retrieve(host).recall(query("蓝色风铃"));
      assert.ok(hits.some(x => x.document.kind === "evidence" && x.document.day === null));
      assert.ok(!retrieve(host).recall(query("蓝色风铃", { day: 4 })).some(x => x.document.kind === "evidence"));
    } finally { await host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("activation retains old cue match, deduplicates same-day repeated text and enforces memory budget", async () => {
  const h = await boot(recallCampus(binding, memory));
  try {
    h.execute(talk("a", "我喜欢推理小说。"));
    h.execute(talk("b", "我喜欢推理小说。"));
    for (let i = 0; i < 8; i++) h.execute(talk(`repeat-${i}`, `推理小说编号${i}，图书记录。`));
    await endMemoryDay(h, "close");
    for (let i = 0; i < 10; i++) await endMemoryDay(h, `gap-${i}`);
    h.execute(talk("today", "新的消防演习")); catchUpEvidence(h);
    const hits = retrieve(h).recall(query("推理小说"));
    assert.ok(hits.some(x => x.document.kind === "entry" && x.document.day === 1));
    assert.ok(hits.some(x => x.reason === "recent-evidence"));
    assert.ok(hits.length <= 6);
    assert.ok(hits.reduce((n, x) => n + JSON.stringify(x.document).length, 0) <= 12000);
    assert.equal(new Set(hits.map(x => JSON.stringify([x.document.kind, x.document.day, x.document.content]))).size, hits.length);
    const recentOnly = retrieve(h).recall(query("不存在的火箭燃料"));
    assert.ok(recentOnly.every(x => x.document.kind === "evidence"));
    const ctx = h.service<ContextSourceV1>(RECALL_CONTEXT_V1)!;
    assert.deepEqual(ctx.read({ scope: "actor", actorId: "同桌", playerText: "第999日发生了什么", location: "教室", visibleCharacterIds: ["同桌"] }), []);
  } finally { await h.close(); }
});
