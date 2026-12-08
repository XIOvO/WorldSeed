import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage, type Context } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { batchIdentityCampus, boundedCognitionCampus } from "../src/worlds/identity-campus.ts";
import { endCognitionDay, openCognitionWorld, runCognitionTurn } from "../src/adapters/cognition.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { COGNITION_SOURCE } from "../src/plugins/character-cif/index.ts";
import { COGNITION_CHECK_V3, COGNITION_REVIEW_V3, IDENTITY_AUDIT_V2, type CognitionCheckV3, type CognitionReviewV3, type IdentityBatchAuditorV2 } from "../src/sdk/services/identity-batch.ts";
import { DAILY_GENERATOR_V2, type DailyGeneratorV2 } from "../src/sdk/services/daily-memory.ts";
import { CONTEXT_V1, type ContextV1 } from "../src/sdk/services/context.ts";
import { TURN_V1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { RECALL_CONTEXT_V1, RETRIEVAL_V1, type RetrievalV1 } from "../src/sdk/services/recall.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import type { IdentityBrief } from "../src/sdk/services/identity-check.ts";
import type { Impact } from "../src/sdk/services/cognition-check.ts";
import { COGNITION_RETRIEVAL_V1, type CognitionRetrievalV1 } from "../src/sdk/services/cognition-retrieval.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import { timedWorld } from "../src/worlds/timed-campus.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";
import { consolidateDailyMemory, closedDays } from "../src/adapters/daily-memory.ts";
import { catchUpEvidence } from "../src/adapters/evidence.ts";
import { reviewCognition } from "../src/adapters/cognition.ts";

const memory: PluginModule = { id: "continuity-memory-fixture", version: "1", inject: [], provides: [DAILY_GENERATOR_V2], apply(ctx) { ctx.provide(DAILY_GENERATOR_V2, { fits: () => true, async generate(b) {
  const entries = b.evidence.filter(e => e.speaker.kind === "player").map(e => ({ content: e.text, importance: 0.8, emotions: ["安心"], cues: ["蓝色书签", "铜色钥匙"].filter(c => e.text.includes(c)), evidenceIds: [e.id] }));
  return { entries, summary: entries.map(e => e.content).join("；") };
} } satisfies DailyGeneratorV2); } };
const makeReviewer = (r: CognitionReviewV3): PluginModule => ({ id: "continuity-review-fixture", version: "1", inject: [], provides: [COGNITION_REVIEW_V3], apply(ctx) { ctx.provide(COGNITION_REVIEW_V3, r); } });
const auditor: PluginModule = { id: "continuity-audit-fixture", version: "1", inject: [], provides: [IDENTITY_AUDIT_V2], apply(ctx) { ctx.provide(IDENTITY_AUDIT_V2, { async auditBatch(e, p) {
  return { items: p.filter(x => x.text !== null).map(x => ({ targetId: x.targetId, version: e.find(y => y.target.id === x.targetId)!.target.version, text: x.text! })), necessity: true, evidence: true, continuity: true, minimality: true, reason: "fixture approval" };
} } satisfies IdentityBatchAuditorV2); } };
const source = (b: IdentityBrief, match: string) => b.evidence.find(e => e.speaker.kind === "player" && e.text.includes(match));
const impact = (targetId: string, groupId: string, evidenceId: string): Impact => ({ targetId, groupId, evidenceId, direction: "oppose", diagnosticity: 1, credibility: 1, novelty: 1, reason: "controlled counterfactual assessment, not a model quality judgment" });
const none = () => ({ l2: { impacts: [] as Impact[], knowledge: [] as { evidenceId: string; quote: string }[] }, identityImpacts: [] as Impact[] });
type Host = Awaited<ReturnType<typeof boot>>;
const speak = (h: Host, id: string, text: string, character = "同桌") => h.execute({ id, type: "talk.say", payload: { character, text } });
const check = (h: Host) => h.service<CognitionCheckV3>(COGNITION_CHECK_V3)!;
const turn = (h: Host) => h.service<TurnV1>(TURN_V1)!;
const prompt = (h: Host, actor: string, text: string) => h.service<ContextV1>(CONTEXT_V1)!.build(turn(h).observe(actor, text), turn(h).capabilities().map(c => c.descriptor));
const decode = (s: string) => s.trim().split("\n").map(line => JSON.parse(line));
const response = (text: string) => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text } }));

test("R4.1.1: continuous calendar emits existing day boundary and original L1/L2/L3 adapters consume it", async () => {
  const r = makeReviewer({ async assess() { return none(); }, async revise() { return []; }, async proposeIdentityBatch() { return []; } });
  const faux = fauxProvider({ provider: "timed-cif-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const base = boundedCognitionCampus({ module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } }, { module: memory, config: null }, { module: r, config: null }, { module: auditor, config: null });
  const h = await boot(timedWorld(base, "2025-04-08", 86390));
  try {
    speak(h, "before-midnight", "今天的记忆");
    h.execute({ id: "advance-midnight", type: "clock.advance", payload: { seconds: 20 } });
    assert.equal(h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view().date, "2025-04-09");
    assert.equal(closedDays(h).length, 1);
    catchUpEvidence(h); assert.deepEqual((await consolidateDailyMemory(h)).failures, []);
    assert.deepEqual((await reviewCognition(h)).failures, []);
    assert.equal(check(h).nextDay("同桌"), 2);
  } finally { await h.close(); }
});

test("R3.6: 30-day v4 pipeline with context-conditioned faux decisions, actor isolation, L1/L2/L3 and SQLite restart", async () => {
  const phases = new Map([[1, "self-reflection"], [3, "value-conflict"], [5, "autonomy"], [8, "responsibility"]]);
  const r = makeReviewer({ async assess(b) {
    const result = none(); if (b.actorId !== "同桌") return result;
    const e = source(b, "成长对话");
    if (!e) return result;
    if (b.day === 1 || b.day === 3) result.l2.impacts.push(impact("social-player", b.day === 1 ? "rapport" : "shared-interest", e.id));
    if (phases.has(b.day)) result.identityImpacts.push(impact("identity-self", phases.get(b.day)!, e.id));
    return result;
  }, async revise(e) { return e.map(x => ({ targetId: x.target.id, text: "我逐渐喜欢和玩家相处，愿意信任他。" })); },
    async proposeIdentityBatch(e) { return e.map(x => ({ targetId: x.target.id, text: "我希望成为能让朋友安心的人，也明白可以坦诚表达自己的不安。" })); } });
  const faux = fauxProvider({ provider: "continuity-decision-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  // The same deterministic policy reads the actual transmitted context each time.
  // It cannot establish how an independent language model interprets that context.
  const policy = (ctx: Context) => {
    const msg = ctx.messages[0]; assert.equal(msg.role, "user");
    const rows = decode(msg.content as string), observation = rows.at(-1).observation;
    const identity = rows.filter(x => x.source === COGNITION_SOURCE && x.stability === "stable").map(x => x.text).join("\n");
    const social = rows.find(x => x.source === COGNITION_SOURCE && x.id === "social-player");
    const recalls = rows.filter(x => x.source === RECALL_CONTEXT_V1).map(x => JSON.parse(x.text));
    if (observation.playerText === "蓝色书签") return response(recalls.some(x => x.memoryKind === "entry" && x.content.includes("蓝色书签")) ? "我记得蓝色书签的约定。" : "我记不清了。");
    if (identity.includes("公平比讨好所有人更重要")) return response("先明确分工，别让别人承担不公平的责任。");
    if (identity.includes("坦诚表达自己的不安")) return response("我愿意帮你，但也想坦诚告诉你我有些不安。");
    if (social?.text.includes("愿意信任他")) return response("我愿意和你一起试试。");
    if (identity.includes("让朋友安心")) return response("我可以帮忙，不过我们先了解一下情况吧。");
    return response("请告诉我更多情况。");
  };
  const profile = batchIdentityCampus({ module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } }, { module: memory, config: null }, { module: r, config: null }, { module: auditor, config: null });
  const dir = mkdtempSync(join(tmpdir(), "cif-r36-")), path = join(dir, "world.sqlite");
  const question = "我想请你帮忙，但可能很麻烦。";
  async function decide(h: Host, actor: string, text: string) {
    faux.setResponses([policy]);
    return (await turn(h).decide(turn(h).observe(actor, text), turn(h).capabilities().map(c => c.descriptor))).args.text;
  }
  let savedPrompt = "", expectedReply = "";
  try {
    const h = await boot(profile, path);
    try {
      const initial = await decide(h, "同桌", question), monitor = await decide(h, "班长", question);
      assert.notEqual(initial, monitor);
      assert.equal(turn(h).capabilities().length, 1); assert.equal(turn(h).capabilities()[0].descriptor.id, "dialogue.speak.v1");
      for (let day = 1; day <= 30; day++) {
        if (day === 1) {
          speak(h, "bookmark", "我答应保留蓝色书签。");
          h.execute({ id: "visit-library", type: "move.go", payload: { destination: "图书馆" } });
          speak(h, "private-key", "铜色钥匙仅告诉管理员。", "管理员");
          h.execute({ id: "leave-library", type: "move.go", payload: { destination: "教室" } });
        }
        speak(h, `d-${day}`, phases.has(day) ? "成长对话 " + day : "普通日常记录 " + day);
        assert.deepEqual((await endCognitionDay(h, `day-${day}`)).cognition.failures, []);
        if (day === 3) {
          assert.equal(check(h).read("同桌").find(t => t.id === "social-player")!.version, 2);
          assert.equal(await decide(h, "同桌", question), "我愿意和你一起试试。");
          assert.equal(check(h).identity("同桌").find(t => t.id === "identity-self")!.version, 1);
        }
      }
      assert.equal(check(h).identity("同桌").find(t => t.id === "identity-self")!.version, 2);
      assert.equal(await decide(h, "同桌", question), "我愿意帮你，但也想坦诚告诉你我有些不安。");
      assert.equal(await decide(h, "班长", question), monitor);
      const rows = decode(prompt(h, "同桌", "蓝色书签").prompt);
      assert.ok(!JSON.stringify(rows.at(-1)).includes("蓝色书签的约定")); // not a pre-scripted old actor reply
      assert.ok(rows.some(x => x.source === RECALL_CONTEXT_V1 && JSON.parse(x.text).content.includes("蓝色书签")));
      assert.ok(!JSON.stringify(rows).includes("铜色钥匙"));
      assert.ok(!JSON.stringify(rows).includes("公平比讨好所有人更重要"));
      assert.equal(await decide(h, "同桌", "蓝色书签"), "我记得蓝色书签的约定。");
      // Semantic paraphrase without lexical overlap: baseline is allowed to miss it.
      const retrieval = h.service<RetrievalV1>(RETRIEVAL_V1)!;
      const query = { actorId: "同桌", location: "教室", visibleCharacterIds: ["同桌", "班长"], text: "夹在册页间的蔚色标记" };
      assert.ok(!retrieval.recall(query).some(x => x.document.content.includes("蓝色书签")));
      savedPrompt = prompt(h, "同桌", question).prompt;
      expectedReply = await decide(h, "同桌", question);
    } finally { await h.close(); }
    const { host } = await openCognitionWorld(profile, path);
    try {
      assert.equal(prompt(host, "同桌", question).prompt, savedPrompt);
      assert.equal(await decide(host, "同桌", question), expectedReply);
      faux.setResponses([policy]); const request = { id: "r36-final", actors: ["同桌"], text: question };
      const a = await runCognitionTurn(host, turn(host), request); assert.equal(a.turn.failure, undefined);
      const before = host.history(); const b = await runCognitionTurn(host, turn(host), request);
      assert.deepEqual(a.turn.receipts, b.turn.receipts); assert.deepEqual(host.history(), before);
    } finally { await host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("R3.6 diagnostic: legitimate accumulated reported facts exceed the context source row cap", async () => {
  const r = makeReviewer({ async assess(b) {
    const result = none();
    if (b.actorId === "同桌") result.l2.knowledge = b.evidence.filter(e => e.speaker.kind === "player").slice(0, 32).map(e => ({ evidenceId: e.id, quote: e.text }));
    return result;
  }, async revise() { return []; }, async proposeIdentityBatch() { return []; } });
  const faux = fauxProvider({ provider: "continuity-cap-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const profile = batchIdentityCampus({ module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } }, { module: memory, config: null }, { module: r, config: null }, { module: auditor, config: null });
  const h = await boot(profile);
  try {
    for (let day = 1; day <= 4; day++) {
      for (let i = 0; i < 32; i++) speak(h, `k-${day}-${i}`, `独立信息 ${day}-${i}`);
      assert.deepEqual((await endCognitionDay(h, `kday-${day}`)).cognition.failures, []);
      if (day < 4) assert.ok(prompt(h, "同桌", "你好").prompt.length > 0);
    }
    // This is an observed failure, deliberately asserted as a diagnostic, not an acceptance pass.
    assert.throws(() => prompt(h, "同桌", "你好"), /context_source_invalid/);
    const before = h.history();
    const result = await runCognitionTurn(h, turn(h), { id: "too-many-claims", actors: ["同桌"], text: "你好" });
    assert.equal(result.turn.failure?.reason, "context_source_invalid"); assert.deepEqual(h.history(), before); assert.equal(faux.state.callCount, 0);
  } finally { await h.close(); }
});

test("R3.6.1: bounded cognition survives accumulated knowledge, retrieves old claims and preserves identity after restart", async () => {
  const r = makeReviewer({ async assess(b) {
    const result = none();
    if (b.actorId === "同桌") result.l2.knowledge = b.evidence.filter(e => e.speaker.kind === "player").slice(0, 32).map(e => ({ evidenceId: e.id, quote: e.text }));
    return result;
  }, async revise() { return []; }, async proposeIdentityBatch() { return []; } });
  const faux = fauxProvider({ provider: "bounded-cap-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const profile = boundedCognitionCampus({ module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } }, { module: memory, config: null }, { module: r, config: null }, { module: auditor, config: null });
  const dir = mkdtempSync(join(tmpdir(), "cif-bounded-")), path = join(dir, "world.sqlite");
  const query = "蓝宝石怀表";
  let saved = "";
  try {
    const h = await boot(profile, path);
    try {
      const base = decode(prompt(h, "同桌", query).prompt).filter(x => x.source === COGNITION_SOURCE && x.stability === "stable");
      for (let day = 1; day <= 8; day++) {
        for (let i = 0; i < 32; i++) speak(h, `bk-${day}-${i}`, day === 1 && i === 0 ? query : `独立信息 ${day}-${i}`);
        assert.deepEqual((await endCognitionDay(h, `bkday-${day}`)).cognition.failures, []);
        const rows = decode(prompt(h, "同桌", query).prompt).filter(x => x.source === COGNITION_SOURCE);
        assert.deepEqual(rows.filter(x => x.stability === "stable"), base);
        assert.ok(rows.length <= base.length + 32);
        assert.ok(rows.some(x => x.id.startsWith("reported-") && x.text.includes(query) && x.text.includes("尚未独立证实")));
        assert.ok(rows.some(x => x.id === "social-player"));
      }
      const broad = h.service<ContextSourceV1>(COGNITION_SOURCE)!.read({ scope: "actor", actorId: "同桌", location: "教室", visibleCharacterIds: ["同桌", "班长"], playerText: "独立信息" });
      assert.equal(broad.filter(x => !x.required).length, 32);
      assert.equal(broad.filter(x => x.required).length, base.length);
      assert.ok(!decode(prompt(h, "班长", query).prompt).some(x => x.source === COGNITION_SOURCE && x.id.startsWith("reported-") && x.text.includes(query)));
      faux.setResponses([(ctx: Context) => {
        const msg = ctx.messages[0]; assert.equal(msg.role, "user");
        assert.ok(decode(msg.content as string).some(x => x.source === COGNITION_SOURCE && x.text.includes(query)));
        return response("我记得你提过这块怀表。");
      }]);
      assert.equal((await runCognitionTurn(h, turn(h), { id: "bounded-actual", actors: ["同桌"], text: query })).turn.failure, undefined);
      assert.equal(faux.state.callCount, 1);
      saved = prompt(h, "同桌", query).prompt;
    } finally { await h.close(); }
    const { host } = await openCognitionWorld(profile, path);
    try { assert.equal(prompt(host, "同桌", query).prompt, saved); } finally { await host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("R3.6.1: independent ranker cold replacement, scoped corpus and invalid ID rejection", async () => {
  const r = makeReviewer({ async assess() { return none(); }, async revise() { return []; }, async proposeIdentityBatch() { return []; } });
  const faux = fauxProvider({ provider: "bounded-replace-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  let invalid = false;
  const ranker: PluginModule = { id: "replacement-cognition-ranker", version: "1.1.0", inject: [], provides: [COGNITION_RETRIEVAL_V1], apply(ctx) {
    ctx.provide(COGNITION_RETRIEVAL_V1, { rank(q, docs) {
      assert.equal(q.actorId, "同桌"); assert.ok(docs.every(d => d.kind !== ("identity" as string)));
      assert.ok(!JSON.stringify(docs).includes("公平比讨好所有人更重要"));
      return [{ id: invalid ? "not-owned" : "social-player", score: 1 }];
    } } satisfies CognitionRetrievalV1);
  } };
  const profile = boundedCognitionCampus({ module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } }, { module: memory, config: null }, { module: r, config: null }, { module: auditor, config: null }, ranker);
  const h = await boot(profile);
  try {
    const source = h.service<ContextSourceV1>(COGNITION_SOURCE)!;
    const query = { scope: "actor" as const, actorId: "同桌", location: "教室", visibleCharacterIds: ["同桌", "班长"], playerText: "你好" };
    const rows = source.read(query);
    assert.ok(rows.some(x => x.required)); assert.equal(rows.filter(x => !x.required).length, 1);
    invalid = true; const before = h.history();
    assert.throws(() => source.read(query), /cognition_retrieval_invalid/);
    assert.deepEqual(h.history(), before);
  } finally { await h.close(); }
  await assert.rejects(() => boot({ ...profile, plugins: profile.plugins.filter(p => p.module !== ranker) }));
});
