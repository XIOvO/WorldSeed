import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { evolvingCampus } from "../src/worlds/evolving-campus.ts";
import { recallCampus } from "../src/worlds/recall-campus.ts";
import { endCognitionDay, openCognitionWorld, reviewCognition, runCognitionTurn } from "../src/adapters/cognition.ts";
import { piCognitionReviewer, piDecision } from "../src/plugins/decision-pi/index.ts";
import { COGNITION_SOURCE } from "../src/plugins/character-cif/index.ts";
import { saturated } from "../src/plugins/character-cif/evolution.ts";
import { COGNITION_CHECK_V1, COGNITION_COMMIT, COGNITION_REVIEW_V1, type CognitionCheckV1, type CognitionReviewV1, type Impact, type ReviewBrief } from "../src/sdk/services/cognition-check.ts";
import { DAILY_GENERATOR_V2, type DailyGeneratorV2 } from "../src/sdk/services/daily-memory.ts";
import { DECISION_V1, TURN_V1, type DecisionV1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { EVIDENCE_V1, type EvidenceV1 } from "../src/sdk/services/evidence.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import type { PluginModule } from "../src/sdk/index.ts";

const rule: PluginModule = { id: "check-rule", version: "1", inject: [], provides: [DECISION_V1], apply(ctx) { ctx.provide(DECISION_V1, { async decide() { return { capability: "dialogue.speak.v1", args: { text: "我明白了。" } }; } } satisfies DecisionV1); } };
const generator: PluginModule = { id: "check-memory", version: "1", inject: [], provides: [DAILY_GENERATOR_V2], apply(ctx) { ctx.provide(DAILY_GENERATOR_V2, { fits: () => true, async generate(b) {
  const entries = b.evidence.filter(e => e.speaker.kind === "player").map(e => ({ content: e.text, importance: 0.8, emotions: [], cues: [], evidenceIds: [e.id] }));
  return { entries, summary: entries.map(e => e.content).join("；") };
} } satisfies DailyGeneratorV2); } };
const binding = { module: rule, config: null }, memory = { module: generator, config: null };
const reviewer = (r: CognitionReviewV1): PluginModule => ({ id: "check-fixture-reviewer", version: "1", inject: [], provides: [COGNITION_REVIEW_V1], apply(ctx) { ctx.provide(COGNITION_REVIEW_V1, r); } });
type Host = Awaited<ReturnType<typeof boot>>;
const check = (h: Host) => h.service<CognitionCheckV1>(COGNITION_CHECK_V1)!;
const player = (h: Host) => check(h).read("同桌").find(t => t.id === "social-player")!;
const speak = (h: Host, id: string, text: string, character = "同桌") => h.execute({ id, type: "talk.say", payload: { character, text } });
const identity = (h: Host) => h.service<ContextSourceV1>(COGNITION_SOURCE)!.read({ scope: "actor", actorId: "同桌", visibleCharacterIds: ["同桌"], location: "教室", playerText: "" }).filter(f => f.stability === "stable");
const influence = (b: ReviewBrief, groupId: string, diagnosticity = 0.8, direction: Impact["direction"] = "oppose", targetId = "social-player", evidenceId = b.evidence[0].id): Impact => ({ targetId, groupId, evidenceId, direction, diagnosticity, credibility: 1, novelty: 1, reason: "夹具评估：该交流对当前认识有诊断意义。" });

test("three distinct relationship routes can progress from neutral to warmth to liking without rewriting identity", async () => {
  // These are authored candidate fixtures, not a claim that these utterances inherently cause affection.
  const routes = [
    [{ group: "rapport", text: "和你聊天很开心。" }, { group: "shared-interest", text: "我也喜欢讨论小说。" }, { group: "understanding", text: "我愿意认真听你的感受。" }, { group: "vulnerability", text: "我想把自己的担忧告诉你。" }],
    [{ group: "boundary", text: "你不愿意的话，我们就不用继续这个话题。" }, { group: "vulnerability", text: "我有时也会为自己的选择担心。" }, { group: "conflict-repair", text: "刚才是我误解了你的意思，我愿意听你解释。" }, { group: "rapport", text: "我很享受和你一起谈这些事情。" }],
    [{ group: "major-change", text: "这段共同交流对我很重要，我想坦诚地告诉你自己的感受。" }, { group: "shared-interest", text: "我发现我们都很喜欢推理小说。" }, { group: "understanding", text: "我尊重你的选择，也愿意理解你的理由。" }],
  ];
  for (const route of routes) {
    let current = route[0], revisions = 0;
    const r = reviewer({ async assess(b) { return b.actorId === "同桌" ? { impacts: [influence(b, current.group, current.group === "major-change" ? 1 : 0.8)], knowledge: [] } : { impacts: [], knowledge: [] }; },
      async revise(eligible) {
        assert.equal(eligible.length, 1); assert.ok(eligible[0].check >= 65); revisions++;
        return [{ targetId: eligible[0].target.id, text: revisions === 1 ? "我逐渐觉得和玩家相处很舒服，愿意更了解他。" : "经过这些交流，我逐渐意识到自己喜欢玩家，但仍保有自己的选择。" }];
      } });
    const h = await boot(evolvingCampus(binding, memory, { module: r, config: null }));
    try {
      const original = identity(h);
      for (let i = 0; i < route.length; i++) {
        current = route[i]; speak(h, `talk-${i}`, current.text);
        const result = await endCognitionDay(h, `day-${i}`);
        assert.deepEqual(result.cognition.failures, []);
      }
      assert.equal(revisions, 2); assert.equal(player(h).version, 3); assert.match(player(h).text, /喜欢玩家/);
      assert.deepEqual(identity(h), original);
      assert.equal(check(h).read("班长").find(t => t.id === "social-player")!.version, 1);
      assert.deepEqual(player(h).ledger.groups, {});
      assert.equal((await reviewCognition(h)).processed, 0);
    } finally { await h.close(); }
  }
});

test("repetition saturates below 65, opposite evidence subtracts, and passing does not force affection", async () => {
  let group = "rapport", direction: Impact["direction"] = "oppose", revisionCalls = 0;
  const r = reviewer({ async assess(b) { return b.actorId === "同桌" ? { impacts: b.evidence.filter(e => e.speaker.kind === "player").map(e => influence(b, group, 1, direction, "social-player", e.id)), knowledge: [] } : { impacts: [], knowledge: [] }; },
    async revise(eligible) { revisionCalls++; return eligible.map(e => ({ targetId: e.target.id, text: null })); } });
  const h = await boot(evolvingCampus(binding, memory, { module: r, config: null }));
  try {
    for (let i = 0; i < 15; i++) { speak(h, `same-${i}`, "和你聊天好开心。"); await endCognitionDay(h, `day-${i}`); }
    assert.equal(player(h).version, 1); assert.equal(revisionCalls, 0);
    assert.ok(player(h).ledger.opposition < 60); assert.ok(player(h).ledger.opposition > 59.9);
    assert.ok(saturated(200, 60) - saturated(100, 60) < saturated(100, 60));
    group = "rapport"; direction = "support"; speak(h, "boundary", "你必须喜欢我。"); await endCognitionDay(h, "boundary-day");
    assert.ok(player(h).ledger.support > 40);
    group = "understanding"; direction = "oppose"; speak(h, "different", "我尊重你的选择。"); await endCognitionDay(h, "different-day");
    assert.equal(revisionCalls, 0);
    group = "vulnerability"; speak(h, "different2", "我想说说自己的担忧。"); await endCognitionDay(h, "different-day2");
    assert.equal(revisionCalls, 1); assert.equal(player(h).version, 1); // abstention is valid
  } finally { await h.close(); }
});

test("new cognitive version restores room for genuinely new evidence, but never counts old sources again", async () => {
  let group = "rapport", count = 0;
  const r = reviewer({ async assess(b) {
    return b.actorId === "同桌" ? { impacts: [influence(b, group)], knowledge: [] } : { impacts: [], knowledge: [] };
  }, async revise(eligible) {
    count++;
    return eligible.map(e => ({ targetId: e.target.id, text: ["我开始喜欢和玩家相处。", "我对他的感情渐渐更深。", "最近的交流使我重新反思这段关系。"][count - 1] }));
  } });
  const h = await boot(evolvingCampus(binding, memory, { module: r, config: null }));
  try {
    for (let i = 0; i < 6; i++) {
      group = i % 2 === 0 ? "rapport" : "shared-interest";
      speak(h, `new-${i}`, i < 4 ? "这是一次新的共同交流 " + i : "我们对共同话题有了新的分歧 " + i);
      assert.deepEqual((await endCognitionDay(h, `new-day-${i}`)).cognition.failures, []);
    }
    assert.equal(player(h).version, 4); assert.equal(count, 3);
    assert.match(player(h).text, /重新反思/);
    const old = h.service<EvidenceV1>(EVIDENCE_V1)!.read("同桌")[0];
    // A trusted adapter normally never supplies a prior-day source. Even if replayed,
    // the same underlying event cannot be scored a second time against this target.
    h.execute({ id: "close-next", type: "clock.next-day", payload: null });
    const request = { actorId: "同桌", day: check(h).nextDay("同桌"), evidenceIds: [old.id] };
    const candidate: Impact = { targetId: "social-player", groupId: "major-change", evidenceId: old.id, direction: "oppose", diagnosticity: 1, credibility: 1, novelty: 1, reason: "replay" };
    assert.deepEqual(check(h).preview(request, { impacts: [candidate], knowledge: [] }), []);
    assert.equal(player(h).version, 4);
  } finally { await h.close(); }
});

test("Pi reviewer and next actual Pi decision consume revised cognition; factual reports remain attributed", async () => {
  const review = fauxProvider({ provider: "check-review-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  review.setResponses([
    ctx => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); const b: ReviewBrief = JSON.parse(msg.content as string); assert.equal(b.actorId, "同桌");
      const words = b.evidence.filter(e => e.speaker.kind === "player");
      return fauxAssistantMessage(JSON.stringify({ impacts: [influence(b, "rapport", 0.8, "oppose", "social-player", words[0].id), influence(b, "shared-interest", 0.8, "oppose", "social-player", words[1].id), influence(b, "direct", 0.8, "oppose", "library-hours", words[2].id)], knowledge: [{ evidenceId: words[1].id, quote: "我喜欢推理小说" }] })); },
    ctx => { const msg = ctx.messages[0]; assert.equal(msg.role, "user"); const b = JSON.parse(msg.content as string); assert.ok(b.eligible.some((e: { target: { id: string } }) => e.target.id === "social-player"));
      return fauxAssistantMessage(JSON.stringify([{ targetId: "social-player", text: "我开始喜欢和玩家一起交流，但仍需了解彼此。" }, { targetId: "library-hours", text: "我尚不能确认图书馆的具体营业时间。" }])); },
    fauxAssistantMessage(JSON.stringify({ impacts: [], knowledge: [] })),
  ]);
  const decision = fauxProvider({ provider: "check-decision-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  decision.setResponses([ctx => { const msg = ctx.messages[0]; assert.equal(msg.role, "user");
    const rows = (msg.content as string).trim().split("\n").map(s => JSON.parse(s));
    const revised = rows.find(r => r.id === "social-player"); assert.equal(revised.revision, "2"); assert.match(revised.text, /开始喜欢/);
    assert.ok(rows.some(r => r.text?.includes("尚未独立证实") && r.text.includes("我喜欢推理小说")));
    return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "我也很期待下次聊天。" } }));
  }]);
  const d = { module: piDecision({ provider: decision.provider, mode: "offline" }, true), config: { provider: decision.provider.id, model: "fixture", mode: "offline" } };
  const r = { module: piCognitionReviewer({ provider: review.provider, mode: "offline" }), config: { provider: review.provider.id, model: "fixture", mode: "offline" } };
  const h = await boot(evolvingCampus(d, memory, r));
  try {
    speak(h, "one", "和你一起聊天很愉快。"); speak(h, "two", "我喜欢推理小说"); speak(h, "three", "我听说图书馆今天的营业时间有变化。");
    const result = await endCognitionDay(h, "today"); assert.deepEqual(result.cognition.failures, []); assert.equal(result.cognition.revised, 2);
    assert.equal(review.state.callCount, 3);
    const turn = await runCognitionTurn(h, h.service<TurnV1>(TURN_V1)!, { id: "next", actors: ["同桌"], text: "明天还聊吗？" });
    assert.equal(turn.turn.failure, undefined); assert.equal(decision.state.callCount, 1);
  } finally { await h.close(); }
});

test("invalid source/group/identity or duplicate impact leaves no partial update; recovery and replay preserve ledger", async () => {
  let mode = "foreign", foreign = "not-an-owned-evidence-id";
  const r = reviewer({ async assess(b) {
    if (b.actorId !== "同桌") return { impacts: [], knowledge: [] };
    const i = influence(b, "major-change", 1);
    if (mode === "foreign") i.evidenceId = foreign;
    if (mode === "group") i.groupId = "invented";
    if (mode === "identity") i.targetId = "identity-self";
    return { impacts: mode === "duplicate" ? [i, i] : [i], knowledge: [] };
  }, async revise(eligible) {
    if (mode === "revision") return [{ targetId: "identity-self", text: "重写身份" }];
    return eligible.map(e => ({ targetId: e.target.id, text: "我对这段关系有新的理解。" }));
  } });
  const profile = evolvingCampus(binding, memory, { module: r, config: null }), dir = mkdtempSync(join(tmpdir(), "cognition-check-")), path = join(dir, "world.sqlite");
  try {
    const h = await boot(profile, path);
    try {
      speak(h, "one", "我们认真交流自己的感受。");
      const ended = await endCognitionDay(h, "day");
      foreign = h.service<EvidenceV1>(EVIDENCE_V1)!.read("班长")[0].id;
      assert.equal(ended.cognition.failures[0].reason, "cognition_evidence_invalid");
      for (const invalid of ["foreign", "group", "identity", "duplicate", "revision"]) {
        mode = invalid; const before = h.history(), result = await reviewCognition(h); assert.equal(result.failures.length, 1);
        assert.equal(check(h).nextDay("同桌"), 1); assert.equal(player(h).ledger.opposition, 0); assert.deepEqual(h.history(), before);
      }
      assert.throws(() => h.execute({ id: "fake", type: COGNITION_COMMIT, payload: {} }), /command_unavailable/);
    } finally { await h.close(); }
    mode = "valid";
    const { host, cognition } = await openCognitionWorld(profile, path);
    try {
      assert.equal(cognition.revised, 1); assert.equal(player(host).version, 2);
      assert.deepEqual(player(host).ledger.groups, {}); assert.equal(player(host).ledger.opposition, 0);
      const audit = host.history().filter(e => e.type === "cognition.reviewed").at(-1)!;
      assert.match(JSON.stringify(audit.payload), /major-change/);
      assert.equal((await reviewCognition(host)).processed, 0);
    } finally { await host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const old = await boot(recallCampus(binding, memory));
  try { assert.equal(old.service(COGNITION_CHECK_V1), undefined); assert.equal((await reviewCognition(old)).processed, 0); } finally { await old.close(); }
});

test("raw authorized evidence remains eligible when L1 omits it; belief revision uses its own higher threshold", async () => {
  const skip: PluginModule = { id: "check-skip-memory", version: "1", inject: [], provides: [DAILY_GENERATOR_V2], apply(ctx) { ctx.provide(DAILY_GENERATOR_V2, { fits: () => true, async generate() { return { entries: [], summary: "" }; } } satisfies DailyGeneratorV2); } };
  let group = "direct";
  const r = reviewer({ async assess(b) {
    assert.equal(b.memory.entries.length, 0);
    return b.actorId === "同桌" ? { impacts: [influence(b, group, 1, "oppose", "belief-friendship")], knowledge: [] } : { impacts: [], knowledge: [] };
  }, async revise(eligible) { return eligible.map(e => ({ targetId: e.target.id, text: "共同完成小事有时能够拉近关系，但并不意味着每个人都希望更加亲近。" })); } });
  const h = await boot(evolvingCampus(binding, { module: skip, config: null }, { module: r, config: null }));
  try {
    speak(h, "one", "有时一起做事也不代表关系很亲近。"); await endCognitionDay(h, "one-day");
    const belief = () => check(h).read("同桌").find(t => t.id === "belief-friendship")!;
    assert.equal(belief().version, 1); assert.ok(belief().ledger.opposition > 40);
    group = "counterexample"; speak(h, "two", "即使关系很好，也有人更愿意独处。");
    assert.equal((await endCognitionDay(h, "two-day")).cognition.revised, 1);
    assert.equal(belief().version, 2); assert.equal(player(h).version, 1);
  } finally { await h.close(); }
});

test("late assessment is rejected by prepared revision fence and retried without duplicated pressure", async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(r => { entered = r; }), pending = new Promise<void>(r => { release = r; });
  let slow = true;
  const r = reviewer({ async assess(b) {
    if (b.actorId !== "同桌") return { impacts: [], knowledge: [] };
    if (slow) { entered(); await pending; }
    return { impacts: [influence(b, "rapport")], knowledge: [] };
  }, async revise() { return []; } });
  const h = await boot(evolvingCampus(binding, memory, { module: r, config: null }));
  try {
    speak(h, "one", "今天的谈话很愉快。");
    const task = endCognitionDay(h, "close"); await started;
    speak(h, "next", "次日新信息"); release();
    const result = await task; assert.equal(result.cognition.failures[0].reason, "prepared_stale");
    assert.equal(player(h).ledger.opposition, 0); assert.equal(check(h).nextDay("同桌"), 1);
    slow = false; assert.equal((await reviewCognition(h)).processed, 1);
    assert.ok(Math.abs(player(h).ledger.opposition - saturated(80, 60)) < 1e-9);
    assert.equal((await reviewCognition(h)).processed, 0);
  } finally { release(); await h.close(); }
});

test("authored thresholds that are mathematically unreachable reject at composition", async () => {
  const r = reviewer({ async assess() { return { impacts: [], knowledge: [] }; }, async revise() { return []; } });
  const profile = evolvingCampus(binding, memory, { module: r, config: null });
  const plugins = profile.plugins.map(p => {
    if (p.module.id !== "character-cif") return p;
    const config = structuredClone(p.config) as { policies: { targetId: string; threshold: number; groups: { capacity: number }[] }[] };
    const policy = config.policies.find(p => p.targetId === "social-player")!;
    policy.groups = policy.groups.slice(0, 1); policy.threshold = policy.groups[0].capacity;
    return { ...p, config };
  });
  await assert.rejects(boot({ ...profile, plugins }), /cognition_threshold_unreachable/);
});
