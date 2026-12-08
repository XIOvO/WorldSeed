import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage, type Context } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { identityCampus, batchIdentityCampus, campusIdentityPolicies } from "../src/worlds/identity-campus.ts";
import { evolvingCampus } from "../src/worlds/evolving-campus.ts";
import { endCognitionDay, openCognitionWorld, reviewCognition, runCognitionTurn } from "../src/adapters/cognition.ts";
import { piDecision, piIdentityReviewer, piIdentityAuditor } from "../src/plugins/decision-pi/index.ts";
import { COGNITION_SOURCE } from "../src/plugins/character-cif/index.ts";
import { COGNITION_CHECK_V1, COGNITION_REVIEW_V1, type CognitionReviewV1, type Impact } from "../src/sdk/services/cognition-check.ts";
import { COGNITION_CHECK_V2, COGNITION_REVIEW_V2, IDENTITY_AUDIT_V1, IDENTITY_COMMIT, type CognitionCheckV2, type CognitionReviewV2, type IdentityAuditorV1, type IdentityBrief, type IdentityEligible, type IdentityProposal } from "../src/sdk/services/identity-check.ts";
import { DAILY_GENERATOR_V2, type DailyGeneratorV2 } from "../src/sdk/services/daily-memory.ts";
import { DECISION_V1, TURN_V1, type DecisionV1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { EVIDENCE_V1, type EvidenceV1 } from "../src/sdk/services/evidence.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { COGNITION_CHECK_V3, COGNITION_REVIEW_V3, IDENTITY_AUDIT_V2, type CognitionCheckV3, type CognitionReviewV3, type IdentityBatchAuditorV2, type JointAudit } from "../src/sdk/services/identity-batch.ts";
import { COGNITION_MATH_V1, type CognitionMathV1 } from "../src/sdk/services/cognition-math.ts";
import { cognitionMath } from "../src/plugins/cognition-math/index.ts";

const rule: PluginModule = { id: "identity-test-rule", version: "1", inject: [], provides: [DECISION_V1], apply(ctx) { ctx.provide(DECISION_V1, { async decide() { return { capability: "dialogue.speak.v1", args: { text: "我明白了。" } }; } } satisfies DecisionV1); } };
const memory: PluginModule = { id: "identity-test-memory", version: "1", inject: [], provides: [DAILY_GENERATOR_V2], apply(ctx) { ctx.provide(DAILY_GENERATOR_V2, { fits: () => true, async generate(b) {
  const entries = b.evidence.filter(e => e.speaker.kind === "player").map(e => ({ content: e.text, importance: 0.8, emotions: [], cues: [], evidenceIds: [e.id] }));
  return { entries, summary: entries.map(e => e.content).join("；") };
} } satisfies DailyGeneratorV2); } };
const binding = { module: rule, config: null }, memoryBinding = { module: memory, config: null };
const reviewer = (r: CognitionReviewV2): PluginModule => ({ id: "identity-test-review", version: "1", inject: [], provides: [COGNITION_REVIEW_V2], apply(ctx) { ctx.provide(COGNITION_REVIEW_V2, r); } });
const auditor = (r: IdentityAuditorV1): PluginModule => ({ id: "identity-test-audit", version: "1", inject: [], provides: [IDENTITY_AUDIT_V1], apply(ctx) { ctx.provide(IDENTITY_AUDIT_V1, r); } });
const empty = () => ({ l2: { impacts: [], knowledge: [] }, identityImpacts: [] });
const revised = "我希望成为能让朋友安心的人，也逐渐明白表达自己的不安并不妨碍我关心朋友。";
const impact = (b: IdentityBrief, groupId: string, targetId = "identity-self", evidenceId = b.evidence.find(e => e.speaker.kind === "player")!.id): Impact => ({ targetId, groupId, evidenceId, direction: "oppose", diagnosticity: 1, credibility: 1, novelty: 1, reason: "夹具：有意义的自我理解冲突。" });
const approve = (e: IdentityEligible, p: IdentityProposal) => ({ targetId: p.targetId, version: e.target.version, text: p.text!, necessity: true, evidence: true, continuity: true, minimality: true, reason: "保留原价值与经历，仅补充对自己的理解。" });
type Host = Awaited<ReturnType<typeof boot>>;
const check = (h: Host) => h.service<CognitionCheckV2>(COGNITION_CHECK_V2)!;
const self = (h: Host) => check(h).identity("同桌").find(t => t.id === "identity-self")!;
const values = (h: Host) => check(h).identity("同桌").find(t => t.id === "identity-values")!;
const speak = (h: Host, id: string, text: string) => h.execute({ id, type: "talk.say", payload: { character: "同桌", text } });
const schedule = new Map([[1, "self-reflection"], [3, "value-conflict"], [5, "autonomy"], [8, "responsibility"]]);
const sentences = new Map([[1, "你也可以告诉我自己的烦恼。"], [3, "互相帮助并不意味着一个人必须承担所有责任。"], [5, "你有权选择是否向我诉说。"], [8, "在我们认真讨论之后，我理解你的不安，也希望你能够照顾自己。"]]);
async function grow(h: Host, end = 8) {
  for (let d = 1; d <= end; d++) {
    if (schedule.has(d)) speak(h, `growth-${d}`, sentences.get(d)!);
    const r = await endCognitionDay(h, `day-${d}`);
    assert.deepEqual(r.cognition.failures, []);
  }
}

test("ordinary relationship growth and repeated single-group evidence never trigger L3 proposal", async () => {
  let proposed = 0, audited = 0, sawHistory = false;
  const r = reviewer({ async assess(b) {
    if (b.actorId !== "同桌") return empty();
    if (b.day > 2 && b.l2Changes.some(c => c.targetId === "social-player" && c.evidenceIds.length)) sawHistory = true;
    return { l2: { impacts: b.day <= 2 ? [impact(b, b.day === 1 ? "rapport" : "shared-interest", "social-player")] : [], knowledge: [] }, identityImpacts: [impact(b, "self-reflection")] };
  }, async revise(e) { return e.map(t => ({ targetId: t.target.id, text: "我逐渐喜欢与玩家相处。" })); }, async proposeIdentity() { proposed++; throw Error("unexpected proposal"); } });
  const a = auditor({ async audit() { audited++; throw Error("unexpected audit"); } });
  const h = await boot(identityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null }));
  try {
    for (let day = 1; day <= 20; day++) { speak(h, `chat-${day}`, "又一次普通的日常对话。"); assert.deepEqual((await endCognitionDay(h, `day-${day}`)).cognition.failures, []); }
    assert.equal(check(h).read("同桌").find(t => t.id === "social-player")!.version, 2); assert.ok(sawHistory);
    assert.equal(self(h).version, 1); assert.equal(values(h).version, 1); assert.ok(self(h).ledger.opposition <= 60);
    assert.equal(proposed, 0); assert.equal(audited, 0);
    assert.deepEqual(check(h).identity("班长"), []);
  } finally { await h.close(); }
});

test("high score from four groups in one day is insufficient; independent multi-day and span gates apply", async () => {
  let proposals = 0;
  const ids = campusIdentityPolicies[0].groups;
  const r = reviewer({ async assess(b) {
    if (b.actorId !== "同桌") return empty();
    const words = b.evidence.filter(e => e.speaker.kind === "player");
    return { l2: { impacts: [], knowledge: [] }, identityImpacts: words.map((e, i) => impact(b, ids[b.day === 1 ? i : (b.day + 2) % ids.length].id, "identity-self", e.id)) };
  }, async revise() { return []; }, async proposeIdentity(e) { proposals++; assert.ok(e.days >= 4 && e.spanDays >= 7 && e.groups >= 4); return { targetId: e.target.id, text: revised }; } });
  const a = auditor({ async audit(e, p) { return approve(e, p); } });
  const h = await boot(identityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null }));
  try {
    for (let i = 0; i < 4; i++) speak(h, `first-${i}`, "第一日不同来源 " + i);
    await endCognitionDay(h, "d1"); assert.ok(self(h).ledger.opposition > 180); assert.equal(proposals, 0);
    for (let d = 2; d <= 7; d++) { speak(h, `new-${d}`, "后续不同经历 " + d); await endCognitionDay(h, `d${d}`); assert.equal(self(h).version, 1); }
    speak(h, "new-8", "新一天而非一次对话集中改变人格。"); await endCognitionDay(h, "d8");
    assert.equal(proposals, 1); assert.equal(self(h).version, 2);
    assert.equal(values(h).version, 1);
  } finally { await h.close(); }
});

test("actual Pi evaluation, proposal and independent audit yield minimal L3 revision seen by next decision", async () => {
  const review = fauxProvider({ provider: "identity-review-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const audit = fauxProvider({ provider: "identity-audit-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const decision = fauxProvider({ provider: "identity-decision-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const assess = (ctx: Context) => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); const b: IdentityBrief = JSON.parse(msg.content as string);
    return fauxAssistantMessage(JSON.stringify(b.actorId === "同桌" ? { l2: { impacts: [], knowledge: [] }, identityImpacts: [impact(b, schedule.get(b.day)!)] } : empty())); };
  review.setResponses([assess, assess, assess, assess, assess, assess, assess,
    ctx => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); const { eligible } = JSON.parse(msg.content as string); assert.ok(eligible.check >= 180); assert.equal(eligible.groups, 4); assert.equal(eligible.days, 4); assert.equal(eligible.spanDays, 7); return fauxAssistantMessage(JSON.stringify({ targetId: "identity-self", text: revised })); }, assess]);
  audit.setResponses([ctx => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); const b = JSON.parse(msg.content as string); assert.equal(b.proposal.text, revised); assert.equal(b.eligible.evidence.length, 4); return fauxAssistantMessage(JSON.stringify(approve(b.eligible, b.proposal))); }]);
  decision.setResponses([ctx => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); const rows = (msg.content as string).trim().split("\n").map(s => JSON.parse(s)); const f = rows.find(r => r.id === "identity-self");
    assert.equal(f.revision, "2"); assert.ok(f.text.includes(revised)); assert.equal(f.stability, "stable"); assert.equal(rows.find(r => r.id === "identity-values").revision, "1");
    return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "我也想试着照顾自己的感受。" } })); }]);
  const profile = identityCampus({ module: piDecision({ provider: decision.provider, mode: "offline" }, true), config: { provider: decision.provider.id, model: "fixture", mode: "offline" } }, memoryBinding,
    { module: piIdentityReviewer({ provider: review.provider, mode: "offline" }), config: { provider: review.provider.id, model: "fixture", mode: "offline" } },
    { module: piIdentityAuditor({ provider: audit.provider, mode: "offline" }), config: { provider: audit.provider.id, model: "fixture", mode: "offline" } });
  const h = await boot(profile);
  try {
    await grow(h); assert.equal(self(h).version, 2); assert.equal(self(h).text, revised); assert.equal(values(h).version, 1); assert.equal(review.state.callCount, 9); assert.equal(audit.state.callCount, 1);
    const result = await runCognitionTurn(h, h.service<TurnV1>(TURN_V1)!, { id: "followup", actors: ["同桌"], text: "你现在怎么看待自己的不安？" }); assert.equal(result.turn.failure, undefined);
    assert.equal(decision.state.callCount, 1);
    const history = h.history().filter(e => e.type === "cognition.reviewed"); assert.ok(history.some(e => JSON.stringify(e.payload).includes("保留原价值与经历")));
  } finally { await h.close(); }
});

test("anchor omission and mismatched audit fail atomically; explicit veto preserves pressure across SQLite reopen", async () => {
  let mode = "omit-anchor";
  const r = reviewer({ async assess(b) { return b.actorId === "同桌" && b.evidence.length ? { l2: { impacts: [], knowledge: [] }, identityImpacts: [impact(b, schedule.get(b.day) ?? "alternative-perspective")] } : empty(); },
    async revise() { return []; }, async proposeIdentity(e) { return { targetId: e.target.id, text: mode === "omit-anchor" ? "我变成完全不同的人。" : revised }; } });
  const a = auditor({ async audit(e, p) { const result = approve(e, p); return mode === "mismatch" ? { ...result, version: 999 } : mode === "veto" ? { ...result, continuity: false, reason: "人格连续性不足。" } : result; } });
  const profile = identityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null }), dir = mkdtempSync(join(tmpdir(), "identity-check-")), path = join(dir, "world.sqlite");
  try {
    const h = await boot(profile, path);
    try {
      await grow(h, 7); speak(h, "growth-8", sentences.get(8)!);
      const result = await endCognitionDay(h, "day-8"); assert.equal(result.cognition.failures[0].reason, "identity_revision_forbidden");
      const before = self(h); assert.equal(before.version, 1); assert.equal(check(h).nextDay("同桌"), 8);
      mode = "mismatch"; assert.equal((await reviewCognition(h)).failures[0].reason, "identity_revision_forbidden"); assert.deepEqual(self(h), before);
      assert.throws(() => h.execute({ id: "fake", type: IDENTITY_COMMIT, payload: {} }), /command_unavailable/);
    } finally { await h.close(); }
    mode = "veto";
    const { host, cognition } = await openCognitionWorld(profile, path);
    try {
      assert.equal(cognition.revised, 0); assert.deepEqual(cognition.failures, []); assert.equal(self(host).version, 1); assert.ok(self(host).ledger.opposition > 180); assert.equal(check(host).nextDay("同桌"), 9);
      assert.ok(host.history().some(e => e.type === "cognition.reviewed" && JSON.stringify(e.payload).includes("人格连续性不足")));
      assert.equal((await reviewCognition(host)).processed, 0);
      mode = "approve"; speak(host, "new", "另一项有意义的新经历。"); assert.equal((await endCognitionDay(host, "day-9")).cognition.revised, 1);
      assert.equal(self(host).version, 2); assert.deepEqual(self(host).ledger.groups, {});
      assert.equal(values(host).version, 1);
    } finally { await host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("identity policy floors, missing audit, foreign source and unauthorized identity target fail closed", async () => {
  let foreign = "", mode = "foreign";
  const r = reviewer({ async assess(b) { if (b.actorId !== "同桌") return empty(); const i = impact(b, "self-reflection"); if (mode === "foreign") i.evidenceId = foreign || "not-owned"; else i.targetId = "identity-unconfigured";
    return { l2: { impacts: [], knowledge: [] }, identityImpacts: [i] }; }, async revise() { return []; }, async proposeIdentity() { throw Error("not eligible"); } });
  const a = auditor({ async audit() { throw Error("not eligible"); } });
  const profile = identityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null });
  await assert.rejects(boot({ ...profile, plugins: profile.plugins.filter(p => p.module !== a) }), /plugin_dependency_missing/);
  const bad = structuredClone(campusIdentityPolicies); bad[0].threshold = 80;
  await assert.rejects(boot(identityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null }, bad)), /identity_policy_invalid/);
  const h = await boot(profile);
  try {
    speak(h, "one", "普通谈话"); assert.equal((await endCognitionDay(h, "day")).cognition.failures[0].reason, "cognition_evidence_invalid");
    foreign = h.service<EvidenceV1>(EVIDENCE_V1)!.read("班长")[0].id;
    assert.equal((await reviewCognition(h)).failures[0].reason, "cognition_evidence_invalid");
    mode = "unknown"; assert.equal((await reviewCognition(h)).failures[0].reason, "identity_target_forbidden");
    assert.equal(self(h).ledger.opposition, 0); assert.equal(check(h).nextDay("同桌"), 1);
    const source = h.service<ContextSourceV1>(COGNITION_SOURCE)!; assert.throws(() => source.read({ scope: "actor", actorId: "同桌", visibleCharacterIds: ["班长"], location: "教室", playerText: "" }), /cif_actor_unavailable/);
  } finally { await h.close(); }
  const legacy: PluginModule = { id: "legacy-review-fixture", version: "1", inject: [], provides: [COGNITION_REVIEW_V1], apply(ctx) { ctx.provide(COGNITION_REVIEW_V1, { async assess() { return { impacts: [], knowledge: [] }; }, async revise() { return []; } } satisfies CognitionReviewV1); } };
  const old = await boot(evolvingCampus(binding, memoryBinding, { module: legacy, config: null }));
  try { assert.equal(old.service(COGNITION_CHECK_V2), undefined); assert.ok(old.service(COGNITION_CHECK_V1)); } finally { await old.close(); }
});

test("core values can evolve only after their higher 240 / six-day / fourteen-day gate; read projections cannot mutate policy", async () => {
  const dates = [1, 3, 6, 9, 12, 15];
  const text = "我珍视真诚和互相帮助，也逐渐认识到帮助需要尊重对方的选择，不替别人决定。";
  let approvals = 0;
  const r = reviewer({ async assess(b) {
    if (b.actorId !== "同桌") return empty();
    const group = campusIdentityPolicies[1].groups[dates.indexOf(b.day)].id;
    return { l2: { impacts: [], knowledge: [] }, identityImpacts: [impact(b, group, "identity-values")] };
  }, async revise() { return []; }, async proposeIdentity(e) {
    assert.equal(e.target.id, "identity-values"); assert.ok(e.check >= 240); assert.equal(e.days, 6); assert.equal(e.spanDays, 14);
    return { targetId: e.target.id, text };
  } });
  const a = auditor({ async audit(e, p) { approvals++; return approve(e, p); } });
  const h = await boot(identityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null }));
  try {
    const projection = values(h); projection.policy.threshold = 1; projection.policy.anchors.length = 0;
    assert.equal(values(h).policy.threshold, 240); assert.equal(values(h).policy.anchors.length, 2);
    for (let day = 1; day <= 15; day++) {
      if (dates.includes(day)) speak(h, `values-${day}`, "新的价值观思考 " + day);
      const result = await endCognitionDay(h, `values-day-${day}`); assert.deepEqual(result.cognition.failures, []);
      if (day < 15) assert.equal(values(h).version, 1);
    }
    assert.equal(approvals, 1); assert.equal(values(h).version, 2); assert.equal(values(h).text, text); assert.equal(self(h).version, 1);
  } finally { await h.close(); }
});

test("late independent identity audit rejects without advancing cognition, then retries once", async () => {
  let entered!: () => void, release!: () => void, slow = true;
  const started = new Promise<void>(r => { entered = r; }), pending = new Promise<void>(r => { release = r; });
  const r = reviewer({ async assess(b) { return b.actorId === "同桌" ? { l2: { impacts: [], knowledge: [] }, identityImpacts: [impact(b, schedule.get(b.day)!)] } : empty(); }, async revise() { return []; }, async proposeIdentity(e) { return { targetId: e.target.id, text: revised }; } });
  const a = auditor({ async audit(e, p) { if (slow) { entered(); await pending; } return approve(e, p); } });
  const h = await boot(identityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null }));
  try {
    await grow(h, 7);
    const before = self(h);
    speak(h, "growth-8", sentences.get(8)!);
    const task = endCognitionDay(h, "day-8"); await started;
    speak(h, "next-day", "新的日常交流。"); release();
    const result = await task; assert.equal(result.cognition.failures[0].reason, "prepared_stale"); assert.deepEqual(self(h), before);
    slow = false; assert.equal((await reviewCognition(h)).revised, 1); assert.equal(self(h).version, 2);
    assert.equal((await reviewCognition(h)).processed, 0);
  } finally { release(); await h.close(); }
});

const batchCheck = (h: Host) => h.service<CognitionCheckV3>(COGNITION_CHECK_V3)!;
const batchDates = [1, 3, 6, 9, 12, 15];
const batchReviewModule = (service: CognitionReviewV3): PluginModule => ({ id: "batch-review-fixture", version: "1", inject: [], provides: [COGNITION_REVIEW_V3], apply(ctx) { ctx.provide(COGNITION_REVIEW_V3, service); } });
const batchAuditModule = (service: IdentityBatchAuditorV2): PluginModule => ({ id: "batch-audit-fixture", version: "1", inject: [], provides: [IDENTITY_AUDIT_V2], apply(ctx) { ctx.provide(IDENTITY_AUDIT_V2, service); } });
const allImpacts = (b: IdentityBrief): import("../src/sdk/services/identity-check.ts").IdentityAssessment => b.actorId !== "同桌" ? empty() : { l2: { impacts: [], knowledge: [] }, identityImpacts: b.identityTargets.map(t => impact(b, t.policy.groups[batchDates.includes(b.day) ? batchDates.indexOf(b.day) : 6].id, t.id)) };
const proposedBatch = (eligible: readonly IdentityEligible[]) => eligible.map(e => ({ targetId: e.target.id, text: e.target.text + "；我逐渐理解自己的感受也值得重视。" }));
const joint = (eligible: readonly IdentityEligible[], proposals: readonly IdentityProposal[]): JointAudit => ({ items: proposals.filter(p => p.text !== null).map(p => ({ targetId: p.targetId, version: eligible.find(e => e.target.id === p.targetId)!.target.version, text: p.text! })), necessity: true, evidence: true, continuity: true, minimality: true, reason: "逐项与联合审核均通过。" });
function withFourTargets(profile: ReturnType<typeof batchIdentityCampus>) {
  return { ...profile, plugins: profile.plugins.map(p => {
    if (p.module.id !== "character-cif") return p;
    const config = structuredClone(p.config) as any;
    const actor = config.actors.find((a: any) => a.actorId === "同桌");
    for (const [id, section, text] of [["identity-dream", "dream", "我希望拥有真诚的友谊。"], ["identity-goal", "possible-self", "我希望成为有责任感的人。"]]) {
      actor.entries.push({ id, kind: "identity", section, text, version: 1, sourceIds: [actor.sources[0].id] });
      config.identityPolicies.push({ ...structuredClone(config.identityPolicies[1]), targetId: id, anchors: [text] });
    }
    // Make all four simultaneously eligible, without weakening any existing threshold.
    Object.assign(config.identityPolicies[0], { threshold: 240, minGroups: 5, minDays: 6, minSpanDays: 14 });
    return { ...p, config };
  }) };
}
async function batchGrow(h: Host, end = 15) {
  for (let d = 1; d <= end; d++) {
    if (batchDates.includes(d)) speak(h, `batch-${d}`, "不同日期的具体经历 " + d);
    const r = await endCognitionDay(h, `batch-day-${d}`); assert.deepEqual(r.cognition.failures, []);
  }
}

test("configurable 1–3 identity limit selects a subset of four independently eligible entries and audits once", async () => {
  for (const limit of [1, 2, 3]) {
    let proposals = 0, audits = 0, calcCalls = 0;
    const r = batchReviewModule({ async assess(b) { const p = allImpacts(b); if (b.actorId === "同桌" && (b.day === 1 || b.day === 3)) p.l2.impacts.push(impact(b, b.day === 1 ? "rapport" : "shared-interest", "social-player")); return p; }, async revise(e) { return e.map(x => ({ targetId: x.target.id, text: "我开始喜欢和玩家相处。" })); }, async proposeIdentityBatch(e) { proposals++; assert.equal(e.length, limit); assert.ok(e.every(x => x.days >= 6 && x.spanDays >= 14 && x.check >= 240)); return proposedBatch(e); } });
    const a = batchAuditModule({ async auditBatch(e, p) { audits++; return joint(e, p); } });
    const replacement: PluginModule = { id: "equivalent-calculator", version: "2", inject: [], provides: [COGNITION_MATH_V1], apply(ctx) { ctx.provide(COGNITION_MATH_V1, {
      weight(m, q, n) { calcCalls++; return 100 * m * q * n; }, saturated(w, c) { return -c * Math.expm1(-w / c); }, net(s, o) { return o - s; },
    } satisfies CognitionMathV1); } };
    const profile = withFourTargets(batchIdentityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null }, campusIdentityPolicies, limit, limit === 2 ? replacement : cognitionMath));
    const h = await boot(profile);
    try {
      await batchGrow(h);
      const entries = batchCheck(h).identity("同桌"); assert.equal(entries.filter(e => e.version === 2).length, limit); assert.equal(entries.filter(e => e.version === 1).length, 4 - limit);
      assert.ok(entries.filter(e => e.version === 1).every(e => e.ledger.opposition >= 240));
      assert.equal(batchCheck(h).read("同桌").find(t => t.id === "social-player")!.version, 2);
      assert.equal(proposals, 1); assert.equal(audits, 1);
      if (limit === 2) assert.ok(calcCalls > 0);
      assert.equal((await reviewCognition(h)).processed, 0);
    } finally { await h.close(); }
  }
});

test("actual Pi batch proposal and joint audit receive three entries once; missing math or invalid limit rejects", async () => {
  const review = fauxProvider({ provider: "joint-review-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const audit = fauxProvider({ provider: "joint-audit-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const assess = (ctx: Context) => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); return fauxAssistantMessage(JSON.stringify(allImpacts(JSON.parse(msg.content as string)))); };
  const responses = Array.from({ length: 11 }, () => assess);
  review.setResponses([...responses, ctx => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); const { eligible } = JSON.parse(msg.content as string); assert.equal(eligible.length, 3); return fauxAssistantMessage(JSON.stringify(proposedBatch(eligible))); }, assess]);
  audit.setResponses([ctx => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); const { eligible, proposals } = JSON.parse(msg.content as string); assert.equal(proposals.length, 3); return fauxAssistantMessage(JSON.stringify(joint(eligible, proposals))); }]);
  const r = { module: piIdentityReviewer({ provider: review.provider, mode: "offline" }, true, true), config: { provider: review.provider.id, model: "fixture", mode: "offline" } };
  const a = { module: piIdentityAuditor({ provider: audit.provider, mode: "offline" }, true, true), config: { provider: audit.provider.id, model: "fixture", mode: "offline" } };
  const profile = withFourTargets(batchIdentityCampus(binding, memoryBinding, r, a));
  await assert.rejects(boot({ ...profile, plugins: profile.plugins.filter(p => p.module.id !== "cognition-math") }), /plugin_dependency_missing/);
  await assert.rejects(boot(batchIdentityCampus(binding, memoryBinding, r, a, campusIdentityPolicies, 4)), /identity_batch_limit_invalid/);
  const h = await boot(profile);
  try {
    await batchGrow(h); assert.equal(batchCheck(h).identity("同桌").filter(e => e.version === 2).length, 3);
    assert.equal(review.state.callCount, 13); assert.equal(audit.state.callCount, 1);
    const math = h.service<CognitionMathV1>(COGNITION_MATH_V1)!;
    assert.equal(math.weight(0.8, 0.5, 0.5), 20); assert.ok(Math.abs(math.saturated(100, 60) - 48.66746382974629) < 1e-6); assert.equal(math.net(15, 80), 65);
    assert.throws(() => math.weight(2, 1, 1), /cognition_math_invalid/);
  } finally { await h.close(); }
});

test("joint veto leaves every identity unchanged; mismatch rejects transaction and valid retry commits exact batch", async () => {
  let mode = "mismatch";
  const r = batchReviewModule({ async assess(b) { return allImpacts(b); }, async revise() { return []; }, async proposeIdentityBatch(e) { return proposedBatch(e); } });
  const a = batchAuditModule({ async auditBatch(e, p) { const audit = joint(e, p); if (mode === "mismatch") audit.items[0].version = 999; if (mode === "veto") { audit.continuity = false; audit.reason = "联合修订存在矛盾。"; } return audit; } });
  const profile = withFourTargets(batchIdentityCampus(binding, memoryBinding, { module: r, config: null }, { module: a, config: null }));
  const dir = mkdtempSync(join(tmpdir(), "joint-identity-")), path = join(dir, "world.sqlite");
  try {
    const h = await boot(profile, path);
    try {
      await batchGrow(h, 14); speak(h, "batch-15", "第六个不同日期的证据。");
      const r = await endCognitionDay(h, "batch-day-15"); assert.equal(r.cognition.failures[0].reason, "identity_revision_forbidden");
      assert.equal(batchCheck(h).nextDay("同桌"), 15);
      assert.ok(batchCheck(h).identity("同桌").every(e => e.version === 1));
    } finally { await h.close(); }
    mode = "veto"; const { host, cognition } = await openCognitionWorld(profile, path);
    try {
      assert.equal(cognition.revised, 0); assert.ok(batchCheck(host).identity("同桌").every(e => e.version === 1 && e.ledger.opposition >= 240));
      assert.equal(batchCheck(host).nextDay("同桌"), 16);
      mode = "approve"; speak(host, "new-16", "另一类有意义的新证据。");
      assert.equal((await endCognitionDay(host, "batch-day-16")).cognition.revised, 3);
      assert.equal(batchCheck(host).identity("同桌").filter(e => e.version === 2).length, 3);
      assert.equal((await reviewCognition(host)).processed, 0);
    } finally { await host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
