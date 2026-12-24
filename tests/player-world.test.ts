import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import { PLAYER_CAPABILITY_CATALOG_V1, type PlayerCapabilityCatalogV1 } from "../src/sdk/services/player-capability.ts";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createDeclaredActionSession } from "../src/adapters/declared-player-action.ts";
import { upgradeAdditiveSave } from "../src/adapters/save-upgrade.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { boot } from "../src/host/boot.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { ACTIVITY_CLOCK_V1, type ActivityClockV1 } from "../src/sdk/services/activity-clock.ts";
import { EVIDENCE_V2, EVENT_TIME_V1, type EventEvidenceV2, type EventTimeV1 } from "../src/sdk/services/evidence-events.ts";
import {
  COGNITION_CHECK_V4, COGNITION_REVIEW_V4, DAILY_GENERATOR_V3, DAILY_MEMORY_V3, IDENTITY_AUDIT_V3,
  type EventCognitionCheck, type EventCognitionReview, type EventDailyGenerator, type EventDailyMemory,
} from "../src/sdk/services/event-consumers.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, type PluginModule, type WorldProfile } from "../src/sdk/index.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../src/sdk/services/dialogue.ts";
import { DIALOGUE_TRANSCRIPT_V1, type DialogueTranscriptV1 } from "../src/sdk/services/dialogue-transcript.ts";
import { RECALL_CONTEXT_V1, RETRIEVAL_V1, type RetrievalV1 } from "../src/sdk/services/recall.ts";
import { STORY_LIFECYCLE_V1, type StoryLifecycleV1 } from "../src/sdk/services/story-lifecycle.ts";
import type { WorldMaintenanceService } from "../src/sdk/services/world-maintenance.ts";
import { activityClockWorld } from "../src/worlds/activity-clock-campus.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { continuousCommissionMemoryCampus, flaggedCommissionMemoryCampus, scheduledCommissionMemoryCampus } from "../src/worlds/commission-campus.ts";
import { declaredActionWorld, withContinuousGroupDialogue } from "../src/worlds/declared-action-campus.ts";
import { eventConsumerWorld } from "../src/worlds/event-consumer-campus.ts";
import { eventEvidenceWorld } from "../src/worlds/event-evidence-campus.ts";
import { boundedCognitionCampus } from "../src/worlds/identity-campus.ts";
import { groupSettledWorld } from "../src/worlds/settled-campus.ts";
import { withScheduledEvidence, withWorldSchedule } from "../src/worlds/scheduled-campus.ts";

type Entry = WorldProfile["plugins"][number];
const actor = "同桌";
const durations = { "教室": { "图书馆": 30 }, "图书馆": { "教室": 40 } };
const wait = { id: "time.wait", args: { seconds: "60" } };
const bind = <T>(service: string, value: T): Entry => ({
  module: { id: `fixture-${service}`, version: "1", inject: [], provides: [service], apply: ctx => { ctx.provide(service, value); } },
  config: null,
});
const typed = mockTypedDecision(req => {
  const action = req.questions.action;
  assert.equal(action.type, "choice");
  const choice = Object.keys(action.criteria).find(key => action.criteria[key].startsWith("Wait for an explicitly"))!;
  const probabilities = Object.fromEntries(Object.keys(action.criteria).map(key => [key, Number(key === choice)]));
  return { model: "fixture", answers: { action: { type: "choice", choice, confidence: 1, probabilities }, speech: { type: "boolean", probability: 0 }, silence: { type: "boolean", probability: 0 } } };
});

function profile(beforeGenerate: () => void | Promise<void> = () => {}, beforeReview: () => void = () => {}, expectedSources = ["talk.spoke"]) {
  const decision = bind(DECISION_V1, { async decide() { return { capability: "dialogue.speak.v1", args: { text: "好的" } }; } } satisfies DecisionV1);
  const generator = bind(DAILY_GENERATOR_V3, {
    fits: () => true,
    async generate(brief) {
      await beforeGenerate();
      const entries = brief.evidence.map(e => ({ content: e.sourceType, importance: 0.8, emotions: [], cues: [], evidenceIds: [e.id] }));
      return { entries, summary: "今天的对话" };
    },
  } satisfies EventDailyGenerator);
  const reviewer = bind(COGNITION_REVIEW_V4, {
    async assess(brief) {
      assert.ok(brief.evidence.every(event => expectedSources.includes(event.sourceType)));
      beforeReview();
      return { l2: { impacts: [], knowledge: [] }, identityImpacts: [] };
    },
    async revise() { return []; },
    async proposeIdentityBatch() { return []; },
  } satisfies EventCognitionReview);
  const auditor = bind(IDENTITY_AUDIT_V3, { async auditBatch() { throw Error("unexpected_identity_audit"); } });
  const base = boundedCognitionCampus(decision, generator, reviewer, auditor);
  const clocked = groupSettledWorld(base, durations, "2025-04-08", 86370);
  const events = eventConsumerWorld(eventEvidenceWorld(clocked), generator, reviewer, auditor);
  return declaredActionWorld(activityClockWorld({ ...events, plugins: [...events.plugins, { module: typed, config: null }] }));
}

test("player world: Pi group dialogue hears earlier candidates without prematurely committing them", async () => {
  const faux = fauxProvider({ provider: "group-draft-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const base = withContinuousGroupDialogue(profile());
  const provider: Entry = {
    module: piDecision({ provider: faux.provider, mode: "offline" }, true),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" },
  };
  const configured = {
    ...base,
    plugins: base.plugins.map(entry => entry.module.provides.includes(DECISION_V1) ? provider : entry),
  };
  const game = await openPlayerWorld(configured);
  const assertion = (npc: string, draft: unknown) => (request: { messages: { content: unknown }[] }) => {
    const input = JSON.parse(String(request.messages[0].content).trimEnd().split("\n").at(-1)!);
    assert.equal(input.observation.self.id, npc);
    assert.deepEqual(input.observation.provisionalDialogue, draft);
    assert.deepEqual(input.observation.recentPublicDialogue, []);
    assert.deepEqual(game.host.history(), []);
  };
  const first = assertion(actor, undefined);
  const next = assertion("班长", [{ speaker: actor, text: "我先提议去图书馆" }]);
  const reply = (text: string) => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text } }));
  try {
    faux.setResponses([request => { first(request); return reply("我先提议去图书馆"); }, request => {
      next(request);
      return fauxAssistantMessage("invalid-json");
    }]);
    await assert.rejects(game.speak("大家有什么建议？", [actor, "班长"]));
    assert.deepEqual(game.host.history(), []);

    faux.setResponses([request => { first(request); return reply("我先提议去图书馆"); }, request => {
      next(request);
      return reply("同意图书馆，我有借书证");
    }]);
    const result = await game.speak("大家有什么建议？", [actor, "班长"]);
    assert.deepEqual(result.receipt.events.slice(0, 2).map(event => event.type), ["talk.spoke", "talk.actor-spoke"]);
    assert.equal(result.maintenance.evidence?.processed, 2);
  } finally { await game.close(); }
});

test("scheduled evidence: delayed facts reach the right closed day and only the traveling actor", async t => {
  const dir = mkdtempSync(join(tmpdir(), "scheduled-evidence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "save.sqlite");
  let generated = 0;
  let reviewed = 0;
  const scheduled = withWorldSchedule(profile(() => { generated++; }, () => { reviewed++; }, ["move.npc-departed", "move.npc-arrived"]), {
    notices: Array.from({ length: 32 }, (_, i) => ({ id: `queue-${i}`, title: "纪要", at: 86375 })),
    trips: [{ id: "late-trip", actor, from: "教室", to: "图书馆", at: 86390 }],
  });
  const configured = withScheduledEvidence(scheduled);
  const first = await openPlayerWorld(configured, path);
  try {
    const action = await first.explicit(wait);
    assert.equal(action.maintenance.schedule?.processed, 32);
    assert.equal(action.maintenance.pending, true);
    assert.equal(first.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!.nextDay(actor), 1);
    assert.equal(generated, 0);
  } finally { await first.close(); }

  const reopened = await openPlayerWorld(configured, path);
  try {
    assert.equal(reopened.startup.schedule?.processed, 2);
    assert.deepEqual(reopened.startup.memory.failures, []);
    assert.deepEqual(reopened.startup.cognition.failures, []);
    assert.equal(generated, 1);
    assert.equal(reviewed, 1);
    const history = reopened.host.history();
    const midnight = history.find(event => event.type === "clock.day-ended")!;
    const evidence = reopened.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
    const records = evidence.read(actor);
    assert.deepEqual(records.map(record => [record.sourceType, record.time?.date, record.time?.second]), [
      ["move.npc-departed", "2025-04-08", 86390],
      ["move.npc-arrived", "2025-04-09", 86420],
    ]);
    assert.ok(records.every(record => record.sourceSequence > midnight.sequence));
    assert.deepEqual(evidence.read("班长"), []);
    const memory = reopened.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!;
    assert.deepEqual(memory.read(actor).map(day => [day.day, day.entries.flatMap(entry => entry.evidenceIds)]),
      [[1, [records[0].id]]]);
    assert.deepEqual(memory.read("班长"), []);
    assert.equal(reopened.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.nextDay(actor), 2);
    assert.equal((await reopened.catchUp()).evidence?.processed, 0);
    assert.equal(generated, 1);
  } finally { await reopened.close(); }

  const resumed = await openPlayerWorld(configured, path);
  try {
    assert.equal(resumed.startup.schedule?.processed, 0);
    assert.equal(resumed.startup.evidence?.processed, 0);
    assert.equal(reviewed, 1);
    const nextDay = await resumed.explicit({ id: "time.wait", args: { seconds: "86400" } });
    assert.deepEqual(nextDay.maintenance.memory.failures, []);
    assert.deepEqual(nextDay.maintenance.cognition.failures, []);
    const memory = resumed.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!;
    const records = resumed.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read(actor);
    assert.deepEqual(memory.read(actor).map(day => [day.day, day.entries.flatMap(entry => entry.evidenceIds)]),
      [[1, [records[0].id]], [2, [records[1].id]]]);
    assert.equal(generated, 2);
    assert.equal(reviewed, 2);
  } finally { await resumed.close(); }
});

test("player world: profile maintenance runs in order, preserves receipts, and can be retried or replaced", async () => {
  const first = "world.maintenance.first.v1";
  const second = "world.maintenance.second.v1";
  const order: string[] = [];
  let fail = false;
  const base = profile();
  const firstProvider = bind(first, {
    run(signal) {
      signal.throwIfAborted();
      order.push("first");
      if (fail) throw Error("fixture");
      return { pending: false };
    },
  } satisfies WorldMaintenanceService);
  const secondProvider = bind(second, {
    run() { order.push("second"); return { pending: false }; },
  } satisfies WorldMaintenanceService);
  const configured = {
    ...base,
    maintenance: [first, second] as const,
    plugins: [...base.plugins, secondProvider, firstProvider],
  };
  await assert.rejects(openPlayerWorld({ ...base, maintenance: [first] }), /world_maintenance_service_missing/);
  const game = await openPlayerWorld(configured);
  try {
    assert.deepEqual(order, ["first", "second"]);
    order.length = 0;
    fail = true;
    const result = await game.speak("维护失败时也保存对白", [actor]);
    const receipt = result.receipt;
    assert.ok(receipt.events.some(event => event.type === "talk.spoke"));
    assert.equal(result.maintenance.evidence?.processed, 1);
    assert.equal(result.maintenance.pending, true);
    assert.deepEqual(result.maintenance.extensions, [
      { service: first, pending: true, failure: true },
      { service: second, pending: false, failure: false },
    ]);
    assert.deepEqual(order, ["first", "second"]);
    fail = false;
    order.length = 0;
    assert.equal((await game.catchUp()).pending, false);
    assert.deepEqual(order, ["first", "second"]);
    assert.equal(game.host.history().filter(event => event.type === "talk.spoke").length, 1);
  } finally { await game.close(); }

  order.length = 0;
  const replacement = bind(first, {
    run() { order.push("replacement"); return { pending: false }; },
  } satisfies WorldMaintenanceService);
  const replaced = await openPlayerWorld({
    ...configured, plugins: [...base.plugins, secondProvider, replacement],
  });
  try { assert.deepEqual(order, ["replacement", "second"]); }
  finally { await replaced.close(); }
  const omitted = await openPlayerWorld(base);
  try { assert.equal(omitted.startup.extensions, undefined); }
  finally { await omitted.close(); }
});

test("player world: closing aborts maintenance and skips later services", async () => {
  const first = "world.maintenance.cancellable.v1";
  const second = "world.maintenance.later.v1";
  const base = profile();
  let calls = 0;
  let waitForClose = false;
  let markStarted!: (signal: AbortSignal) => void;
  const started = new Promise<AbortSignal>(resolve => { markStarted = resolve; });
  const game = await openPlayerWorld({
    ...base,
    maintenance: [first, second],
    plugins: [
      ...base.plugins,
      bind(first, {
        run(signal) {
          if (!waitForClose) return { pending: false };
          markStarted(signal);
          return new Promise(resolve => signal.addEventListener("abort", () => resolve({ pending: true }), { once: true }));
        },
      } satisfies WorldMaintenanceService),
      bind(second, {
        run() { calls++; return { pending: false }; },
      } satisfies WorldMaintenanceService),
    ],
  });
  try {
    waitForClose = true;
    const retry = game.catchUp();
    const signal = await started;
    await game.close();
    assert.equal(signal.aborted, true);
    assert.equal((await retry).pending, true);
    assert.equal(calls, 1);
  } finally { await game.close(); }
});

test("player world: speech archives on commit and confirmed midnight runs L1 then CIF", async () => {
  let calls = 0;
  const game = await openPlayerWorld(profile(() => { calls++; }));
  try {
    const spoken = await game.speak("明天见", [actor]);
    assert.equal(spoken.maintenance.evidence?.processed, 1);
    assert.equal(calls, 0);
    const preview = await game.interpret("等60秒");
    assert.equal(preview.kind, "confirmation");
    const cancelled = game.cancel(preview.preview.id);
    assert.equal(cancelled.speech, null);
    assert.equal(game.host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1)!.view().day, 1);
    const next = await game.interpret("等60秒");
    assert.equal(next.kind, "confirmation");
    const done = await game.confirm(next.preview.id);
    assert.ok(done.receipt.events.some(e => e.type === "clock.day-ended"));
    assert.equal(done.maintenance.pending, false);
    assert.equal(done.maintenance.memory.recorded, 2);
    const memory = game.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!;
    const evidence = game.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read(actor);
    assert.equal(evidence[0].time?.day, 1);
    assert.deepEqual(memory.read(actor)[0].entries[0].evidenceIds, [evidence[0].id]);
    assert.equal(game.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.nextDay(actor), 2);
    assert.equal((await game.catchUp()).memory.processed, 0);
    assert.equal(calls, 2);
  } finally { await game.close(); }
});

test("player world: startup recovers committed facts, failed L1 and CIF resume without redoing successful work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "player-world-"));
  const path = join(dir, "save.sqlite");
  let failMemory = true;
  let failReview = true;
  let generated = 0;
  const world = profile(() => {
    generated++;
    if (failMemory) throw Error("provider failure");
  }, () => { if (failReview) throw Error("review failure"); });
  try {
    const host = await boot(world, path);
    const session = createDeclaredActionSession(host);
    try {
      await session.speak("先保存，再进行整理", [actor]);
      await session.explicit(wait);
      assert.equal(host.service<EventEvidenceV2>(EVIDENCE_V2)!.read(actor).length, 0);
    } finally { session.close(); await host.close(); }

    const game = await openPlayerWorld(world, path);
    try {
      assert.equal(game.startup.evidence?.processed, 1);
      assert.equal(game.startup.memory.failures.length, 2);
      assert.equal(game.startup.pending, true);
      assert.equal(game.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.nextDay(actor), 1);
      // A new action has its own persisted receipt even if the backlog still fails.
      const action = await game.explicit(wait);
      assert.ok(action.receipt.events.some(e => e.type === "clock.advanced"));
      assert.equal(action.maintenance.pending, true);
      assert.equal(action.maintenance.memory.failures.length, 2);
      failMemory = false;
      const partiallyRecovered = await game.catchUp();
      assert.equal(partiallyRecovered.memory.recorded, 2);
      assert.equal(partiallyRecovered.cognition.failures.length, 2);
      const attempts = generated;
      failReview = false;
      const recovered = await game.catchUp();
      assert.equal(recovered.pending, false);
      assert.equal(recovered.evidence?.processed, 0);
      assert.equal(recovered.memory.processed, 0);
      assert.equal(generated, attempts);
      assert.equal(game.host.history().filter(e => e.type === "talk.spoke").length, 1);
    } finally { await game.close(); }

    const reopened = await openPlayerWorld(world, path);
    try {
      assert.equal(reopened.startup.pending, false);
      assert.equal(reopened.startup.cognition.processed, 0);
      assert.equal(reopened.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!.read(actor).length, 1);
    } finally { await reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("player world: concurrent input is fenced during maintenance, with bounded multi-day backlog", async () => {
  let signalStarted!: () => void;
  let allowGeneration!: () => void;
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  const allowed = new Promise<void>(resolve => { allowGeneration = resolve; });
  const game = await openPlayerWorld(profile(async () => {
    signalStarted();
    await allowed;
  }));
  try {
    await game.speak("开始测试", [actor]);
    const turn = game.explicit(wait);
    try {
      await Promise.race([started, turn.then(() => { throw Error("expected_generation_to_start"); })]);
      await assert.rejects(game.interpret("等60秒"), /player_world_busy/);
    } finally { allowGeneration(); }
    assert.equal((await turn).maintenance.pending, false);
    for (let day = 0; day < 6; day++) {
      game.host.execute({ id: `seed-backlog-${day}`, type: "clock.next-day", payload: null });
    }
    const first = await game.catchUp();
    assert.equal(first.pending, true);
    assert.equal(game.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!.nextDay(actor), 6);
    assert.equal((await game.catchUp()).pending, false);
  } finally { await game.close(); }
});

test("player world: declared actions can run with all memory and evidence plugins omitted", async () => {
  const base = { ...agentCampus, plugins: [...agentCampus.plugins, { module: typed, config: null }] };
  const game = await openPlayerWorld(declaredActionWorld(activityClockWorld(groupSettledWorld(base, durations, "2025-04-08", 86370))));
  try {
    const result = await game.explicit(wait);
    assert.equal(result.maintenance.pending, false);
    assert.equal(result.maintenance.evidence?.processed, 0);
    assert.equal(result.maintenance.memory.processed, 0);
    assert.equal(game.host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1)!.view().day, 2);
  } finally { await game.close(); }
});

test("player action model sees player-witnessed dialogue and excludes an NPC-only exchange from History", async () => {
  const secret = "后台私聊唯一标记", witnessed = "你刚才看到操场了吗";
  const owner: PluginModule = {
    id: "npc-private-fixture", version: "1", inject: [DOMAIN_REGISTRY, DIALOGUE_V1], provides: [], apply(ctx) {
      const domain = domainRegistry(ctx).register({ namespace: "npc-private", initial: null, commands: {
        "npc-private.exchange": (_s, payload) => [{ type: "npc-private.spoke", payload }],
      }, reducers: { "npc-private.spoke": (_s, payload) => payload } });
      ctx.effect(() => domain.dispose);
      const dialogue = ctx.get(DIALOGUE_V1) as DialogueV1;
      const history = dialogue.history;
      // Model a future broad diagnostic view with background exchanges mixed in.
      dialogue.history = () => [...history(), { character: "班长", player: "同桌", reply: secret }];
    },
  };
  let observed = "";
  const typed = mockTypedDecision(req => {
    observed = JSON.stringify(req.state);
    const action = req.questions.action;
    assert.equal(action.type, "choice");
    const choice = Object.keys(action.criteria).find(key => action.criteria[key].startsWith("Wait for an explicitly"))!;
    const probabilities = Object.fromEntries(Object.keys(action.criteria).map(key => [key, Number(key === choice)]));
    return { model: "fixture", answers: { action: { type: "choice", choice, confidence: 1, probabilities }, speech: { type: "boolean", probability: 0 }, silence: { type: "boolean", probability: 0 } } };
  });
  const base = profile();
  const plugins = base.plugins.map(p => p.module.id === "typed-decision-mock" ? { ...p, module: typed } : p);
  const game = await openPlayerWorld({ ...base, plugins: [...plugins, { module: owner, config: null }] });
  try {
    await game.speak(witnessed, [actor]);
    game.host.execute({ id: "npc-private-fixture", type: "npc-private.exchange", payload: { text: secret, audience: ["班长", actor] } });
    const preview = await game.interpret("等60秒");
    assert.equal(preview.kind, "confirmation");
    assert.ok(game.host.history().some(e => e.type === "npc-private.spoke"));
    assert.ok(observed.includes(witnessed));
    assert.ok(!observed.includes(secret));
  } finally { await game.close(); }
});

test("player world: reading club commission recovers GM, Evidence, L1 and CIF in order without replay", async t => {
  const dir = mkdtempSync(join(tmpdir(), "commission-maintenance-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "world.sqlite");
  const monitor = "班长";
  const commissionNode = "reading-list-request";
  const extensionName = "world.maintenance.commission-checkpoint.v1";
  const trace: string[] = [];
  let decisions = 0;
  let failExtension = true;
  let failMemory = true;
  let failReview = true;
  const decision = bind(DECISION_V1, {
    async decide() {
      if (++decisions === 1) throw Error("fixture_gm_unavailable");
      return { capability: "commission.propose.v1", args: { text: "一起整理读书会的报名表吧。" } };
    },
  } satisfies DecisionV1);
  const generator = bind(DAILY_GENERATOR_V3, {
    fits: () => true,
    async generate(brief) {
      trace.push(`memory:${brief.actorId}`);
      assert.deepEqual(brief.evidence.map(item => item.sourceType), ["commission.received"]);
      if (failMemory && brief.actorId === actor) throw Error("fixture_memory_unavailable");
      return { summary: "收到了读书会委托", entries: brief.evidence.map(item => ({
        content: "班长提出整理报名表的委托。", importance: 0.8, emotions: [], cues: [], evidenceIds: [item.id],
      })) };
    },
  } satisfies EventDailyGenerator);
  const reviewer = bind(COGNITION_REVIEW_V4, {
    async assess(brief) {
      trace.push(`review:${brief.actorId}`);
      assert.deepEqual(brief.evidence.map(item => item.sourceType), ["commission.received"]);
      assert.deepEqual(brief.memory.entries[0].evidenceIds, brief.evidence.map(item => item.id));
      if (failReview && brief.actorId === actor) throw Error("fixture_review_unavailable");
      return { l2: { impacts: [], knowledge: [] }, identityImpacts: [] };
    },
    async revise() { return []; },
    async proposeIdentityBatch() { return []; },
  } satisfies EventCognitionReview);
  const auditor = bind(IDENTITY_AUDIT_V3, { async auditBatch() { throw Error("unexpected_identity_audit"); } });
  const extension: PluginModule = {
    id: "commission-checkpoint-fixture", version: "1.0.0",
    inject: [STORY_LIFECYCLE_V1, EVIDENCE_V2], provides: [extensionName],
    apply(ctx) {
      const story = ctx.get(STORY_LIFECYCLE_V1) as StoryLifecycleV1;
      const evidence = ctx.get(EVIDENCE_V2) as EventEvidenceV2;
      ctx.provide(extensionName, { run() {
        const active = story.status(commissionNode).phase === "active";
        const archived = evidence.read(actor).some(item => item.sourceType === "commission.received");
        if (active && !archived) {
          trace.push("active-before-evidence");
          if (failExtension) throw Error("fixture_extension_unavailable");
        }
        return { pending: false };
      } } satisfies WorldMaintenanceService);
    },
  };
  const base = flaggedCommissionMemoryCampus(decision, { module: typed, config: null }, { generator, reviewer, auditor });
  const profile = { ...base, plugins: [...base.plugins, { module: extension, config: null }], maintenance: [extensionName] as const };
  const game = await openPlayerWorld(profile, file);
  let clockFactId: number;
  try {
    await game.opening!.confirm({ name: "新生", class: "class-a" });
    const turn = await game.explicit({ id: "time.wait", args: { seconds: "4500" } });
    const clockFact = turn.receipt.events.find(event => event.type === "clock.advanced");
    assert.ok(clockFact);
    clockFactId = clockFact.sequence;
    assert.equal(turn.maintenance.gm?.failure, true);
    assert.equal(turn.maintenance.pending, true);
    assert.equal(game.host.history().some(event => event.type === "commission.received"), false);
    assert.equal(turn.maintenance.evidence?.processed, 0);
  } finally { await game.close(); }

  const reopened = await openPlayerWorld(profile, file);
  let sourceSequence: number;
  let midnightSequence: number;
  try {
    assert.equal(reopened.startup.gm?.completed, 1);
    assert.equal(reopened.startup.extensions?.[0].failure, true);
    assert.equal(reopened.startup.evidence?.processed, 1);
    assert.deepEqual(trace, ["active-before-evidence"]);
    const history = reopened.host.history();
    const [receipt] = history.filter(event => event.type === "commission.received");
    sourceSequence = receipt.sequence;
    assert.equal(history.filter(event => event.sequence === clockFactId && event.type === "clock.advanced").length, 1);
    const stageTypes = ["schedule.opened", "flags.ingested", "story.triggered", "story.offer-ready", "gm.ingested",
      "gm.deferred", "commission.received", "story.lifecycle-ingested", "evidence.event-delivered"];
    let previous = clockFactId;
    for (const type of stageTypes) {
      const event = history.find(event => event.type === type && event.sequence > previous);
      assert.ok(event, `expected ${type} after sequence ${previous}`);
      previous = event.sequence;
    }

    const archive = reopened.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
    assert.deepEqual(archive.read(actor).map(item => item.sourceSequence), [sourceSequence]);
    assert.deepEqual(archive.read(monitor).map(item => item.sourceSequence), [sourceSequence]);
    assert.deepEqual(archive.read("管理员"), []);
    failExtension = false;
    assert.equal((await reopened.catchUp()).pending, false);

    const nextDay = await reopened.explicit({ id: "time.wait", args: { seconds: "53100" } });
    const midnight = nextDay.receipt.events.find(event => event.type === "clock.day-ended");
    assert.ok(midnight);
    midnightSequence = midnight.sequence;
    assert.equal(nextDay.maintenance.pending, true);
    assert.deepEqual(nextDay.maintenance.memory.failures.map(item => item.actorId), [actor]);
    assert.deepEqual(nextDay.maintenance.cognition.failures, []);
    assert.ok(trace.indexOf(`memory:${monitor}`) < trace.indexOf(`review:${monitor}`));
    assert.ok(trace.includes(`review:${monitor}`));
    assert.ok(!trace.includes(`review:${actor}`));

    failMemory = false;
    const retry = await reopened.catchUp();
    assert.equal(retry.memory.recorded, 1);
    assert.deepEqual(retry.cognition.failures.map(item => item.actorId), [actor]);
  } finally { await reopened.close(); }

  failReview = false;
  const resumed = await openPlayerWorld(profile, file);
  try {
    assert.equal(resumed.startup.pending, false);
    assert.equal(resumed.startup.evidence?.processed, 0);
    assert.equal(resumed.startup.memory.processed, 0);
    assert.equal(resumed.startup.cognition.revised, 0);
    assert.equal(trace.filter(step => step === `memory:${monitor}`).length, 1);
    assert.equal(trace.filter(step => step === `review:${monitor}`).length, 1);
    assert.equal(trace.filter(step => step === `memory:${actor}`).length, 2);
    assert.equal(trace.filter(step => step === `review:${actor}`).length, 2);
    assert.equal(decisions, 2);
    const history = resumed.host.history();
    assert.deepEqual(history.filter(event => event.type === "clock.day-ended").map(event => event.sequence), [midnightSequence]);
    assert.deepEqual(history.filter(event => event.type === "commission.received").map(event => event.sequence), [sourceSequence]);
    assert.equal(history.filter(event => event.type === "evidence.event-delivered" && object(event.payload).sourceSequence === sourceSequence).length, 1);
    assert.equal(resumed.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.nextDay(actor), 2);
    assert.equal(resumed.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!.read(actor).length, 1);
    assert.equal((await resumed.catchUp()).pending, false);
    assert.equal(resumed.host.history().length, history.length);
  } finally { await resumed.close(); }
});

test("player world: adding a plugin offline preserves evidence, daily memory and cognition progress", async t => {
  const folder = mkdtempSync(join(tmpdir(), "player-save-upgrade-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const original = join(folder, "source.sqlite"), copy = join(folder, "upgraded.sqlite");
  let generated = 0;
  const source = profile(() => { generated++; });
  const added = "world.tutorial-notes.v1";
  const target = { id: source.id + "-notes", plugins: [...source.plugins, bind(added, { title: "游玩笔记" })] };
  const archive = (game: Awaited<ReturnType<typeof openPlayerWorld>>) => game.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
  const memory = (game: Awaited<ReturnType<typeof openPlayerWorld>>) => game.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!;
  const cognition = (game: Awaited<ReturnType<typeof openPlayerWorld>>) => game.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!;
  const game = await openPlayerWorld(source, original);
  let history, evidence, diary, reviewDay;
  try {
    await game.speak("明天见", [actor]);
    const result = await game.explicit(wait);
    assert.equal(result.maintenance.pending, false);
    history = game.host.history();
    evidence = archive(game).read(actor);
    diary = memory(game).read(actor);
    reviewDay = cognition(game).nextDay(actor);
    assert.ok(evidence.length > 0 && diary.length > 0 && reviewDay > 1);
  } finally { await game.close(); }

  const generationCalls = generated;
  assert.deepEqual((await upgradeAdditiveSave(original, copy, source, target)).addedNamespaces, []);
  const upgraded = await openPlayerWorld(target, copy);
  try {
    assert.equal(upgraded.startup.pending, false);
    assert.deepEqual(upgraded.host.service(added), { title: "游玩笔记" });
    assert.deepEqual(upgraded.host.history(), history);
    assert.deepEqual(archive(upgraded).read(actor), evidence);
    assert.deepEqual(memory(upgraded).read(actor), diary);
    assert.equal(cognition(upgraded).nextDay(actor), reviewDay);
    assert.equal(generated, generationCalls);
    const action = await upgraded.speak("今天继续", [actor]);
    assert.ok(action.receipt.events.some(event => event.type === "talk.spoke"));
    assert.equal(archive(upgraded).read(actor).length, evidence.length + 1);
  } finally { await upgraded.close(); }
});

for (const backlog of [false, true]) {
  test(`reading club: cross-midnight travel uses occurrence dates on reopen (${backlog ? "schedule backlog" : "mid-trip save"})`, async t => {
    const folder = mkdtempSync(join(tmpdir(), "commission-overnight-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const file = join(folder, "campus.sqlite");
    const registrationAt = 9 * 3600 + 15 * 60;
    const midTripAt = 86_395, afterArrivalAt = 86_430;
    const generated: string[] = [], reviewed: string[] = [];
    const decision = bind(DECISION_V1, { async decide() {
      return { capability: "commission.propose.v1", args: { text: "请整理读书会报名表。" } };
    } } satisfies DecisionV1);
    const generator = bind(DAILY_GENERATOR_V3, {
      fits: () => true,
      async generate(brief) {
        generated.push(`${brief.actorId}:${brief.day}`);
        return { summary: "读书会和行程", entries: brief.evidence.map(item => ({
          content: item.sourceType, importance: 0.8, emotions: [], cues: [], evidenceIds: [item.id],
        })) };
      },
    } satisfies EventDailyGenerator);
    const reviewer = bind(COGNITION_REVIEW_V4, {
      async assess(brief) {
        reviewed.push(`${brief.actorId}:${brief.day}`);
        assert.deepEqual(brief.memory.entries.flatMap(item => item.evidenceIds), brief.evidence.map(item => item.id));
        return { l2: { impacts: [], knowledge: [] }, identityImpacts: [] };
      },
      async revise() { return []; },
      async proposeIdentityBatch() { return []; },
    } satisfies EventCognitionReview);
    const auditor = bind(IDENTITY_AUDIT_V3, { async auditBatch() { throw Error("unexpected_identity_audit"); } });
    const base = scheduledCommissionMemoryCampus(decision, { module: typed, config: null }, { generator, reviewer, auditor });
    const profile: WorldProfile = backlog ? {
      ...base, id: base.id + "-backlog",
      plugins: base.plugins.map(entry => {
        if (entry.module.id !== "world-schedule") return entry;
        const config = object(entry.config);
        assert.ok(Array.isArray(config.notices));
        const notices = Array.from({ length: 32 }, (_, i) => ({ id: `night-notice-${i}`, title: "夜间公告", at: 86_385 }));
        return { ...entry, config: { ...config, notices: [...config.notices, ...notices] } };
      }),
    } : base;
    type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
    const advance = (game: Game, seconds: number) => game.explicit({ id: "time.wait", args: { seconds: String(seconds) } });
    const archive = (game: Game) => game.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
    const diary = (game: Game) => game.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!;
    const travel = (game: Game) => archive(game).read(actor).filter(item => item.sourceType.startsWith("move.npc-"));

    const game = await openPlayerWorld(profile, file);
    try {
      await game.opening!.confirm({ name: "新生", class: "class-a" });
      const registration = await advance(game, registrationAt - 8 * 3600);
      assert.equal(registration.maintenance.gm?.completed, 1);
      assert.equal(game.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.status("reading-list-request").phase, "active");

      const beforeSave = await advance(game, (backlog ? afterArrivalAt : midTripAt) - registrationAt);
      if (backlog) {
        assert.equal(beforeSave.maintenance.schedule?.pending, true);
        assert.equal(beforeSave.maintenance.schedule?.processed, 32);
        assert.equal(beforeSave.maintenance.memory.processed, 0);
        assert.equal(beforeSave.maintenance.cognition.processed, 0);
        assert.deepEqual(travel(game), []);
        assert.equal(diary(game).nextDay(actor), 1);
      } else {
        assert.equal(beforeSave.maintenance.schedule?.pending, false);
        assert.deepEqual(travel(game).map(item => [item.sourceType, item.time?.second]), [["move.npc-departed", 86_390]]);
        assert.equal(diary(game).nextDay(actor), 1);
      }
      assert.deepEqual(generated, []);
    } finally { await game.close(); }

    const resumed = await openPlayerWorld(profile, file);
    try {
      if (backlog) {
        assert.equal(resumed.startup.schedule?.processed, 2);
        assert.equal(resumed.startup.pending, false);
      } else {
        assert.equal(resumed.startup.schedule?.processed, 0);
        assert.equal(travel(resumed).length, 1);
        assert.equal((await advance(resumed, afterArrivalAt - midTripAt)).maintenance.pending, false);
      }
      assert.equal(resumed.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.status("reading-list-request").phase, "active");
      const records = travel(resumed);
      assert.deepEqual(records.map(item => [item.sourceType, item.time?.date, item.time?.time]), [
        ["move.npc-departed", "2025-04-08", "23:59:50"],
        ["move.npc-arrived", "2025-04-09", "00:00:20"],
      ]);
      const history = resumed.host.history();
      const timeline = resumed.host.service<EventTimeV1>(EVENT_TIME_V1)!.timeline(history);
      assert.deepEqual(records.map(item => timeline.get(item.sourceSequence)?.second),
        backlog ? [afterArrivalAt, afterArrivalAt] : [midTripAt, afterArrivalAt]);
      assert.deepEqual(records.map(item => object(history.find(event => event.sequence === item.sourceSequence)!.payload).at),
        [86_390, 86_420]);
      assert.deepEqual(archive(resumed).read("班长").map(item => item.sourceType), ["commission.received"]);
      assert.deepEqual(archive(resumed).read("管理员"), []);
      const firstDay = diary(resumed).read(actor);
      const firstDayEvidence = archive(resumed).read(actor).filter(item => item.time?.day === 1).map(item => item.id);
      assert.deepEqual(firstDay.map(day => [day.day, day.entries.flatMap(entry => entry.evidenceIds)]), [[1, firstDayEvidence]]);

      await advance(resumed, 86400);
      assert.deepEqual(diary(resumed).read(actor).map(day => [day.day, day.entries.flatMap(entry => entry.evidenceIds)]),
        [[1, firstDayEvidence], [2, [records[1].id]]]);
      assert.deepEqual(generated.slice().sort(), [`${actor}:1`, `${actor}:2`, "班长:1"].sort());
      assert.deepEqual(reviewed.slice().sort(), generated.slice().sort());
    } finally { await resumed.close(); }

    const final = await openPlayerWorld(profile, file);
    try {
      assert.equal(final.startup.pending, false);
      assert.equal(final.startup.evidence?.processed, 0);
      assert.equal(final.startup.memory.processed, 0);
      assert.equal(final.startup.cognition.processed, 0);
      assert.equal(travel(final).length, 2);
      assert.equal(generated.length, 3);
      assert.equal(reviewed.length, 3);
      assert.equal(final.host.history().filter(event => event.type === "commission.received").length, 1);
    } finally { await final.close(); }
  });
}

async function openRecallScenario(t: TestContext, extras: readonly string[] = []) {
  const folder = mkdtempSync(join(tmpdir(), "commission-recall-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "world.sqlite");
  const outsider = "管理员", promise = "我负责建立读书会的线上表单，代号是青柠。";
  const draft = "还没提交的草稿，代号是松子。";
  const faux = fauxProvider({ provider: "commission-recall-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const decision = {
    module: piDecision({ provider: faux.provider, mode: "offline" }, true),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" },
  };
  const reply = (text: string) => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text } }));
  // Preserve the committed speaker's words. Never seed a memory from the expected answer.
  const generator = bind(DAILY_GENERATOR_V3, {
    fits: () => true,
    async generate(brief) {
      return { summary: "校园活动", entries: brief.evidence.map(e => ({
        content: e.sourceType === "talk.spoke" ? String(object(e.payload).reply) : e.sourceType,
        importance: 0.8, emotions: [], cues: [], evidenceIds: [e.id],
      })) };
    },
  } satisfies EventDailyGenerator);
  const reviewer = bind(COGNITION_REVIEW_V4, {
    async assess() { return { l2: { impacts: [], knowledge: [] }, identityImpacts: [] }; },
    async revise() { return []; },
    async proposeIdentityBatch() { return []; },
  } satisfies EventCognitionReview);
  const auditor = bind(IDENTITY_AUDIT_V3, { async auditBatch() { throw Error("unexpected_identity_audit"); } });
  const config = continuousCommissionMemoryCampus(decision, { module: typed, config: null }, { generator, reviewer, auditor });
  const game = await openPlayerWorld(config, file);
  const participants = [actor, "班长"];
  let sourceSequence: number;
  try {
    await game.opening!.confirm({ name: "新生", class: "class-a" });
    faux.setResponses([fauxAssistantMessage(JSON.stringify({
      capability: "commission.propose.v1", args: { text: "请帮忙整理读书会报名。" },
    }))]);
    const registration = await game.explicit({ id: "time.wait", args: { seconds: "4500" } });
    assert.equal(registration.maintenance.gm?.completed, 1);
    assert.equal(game.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.status("reading-list-request").phase, "active");
    const prompt = "谁来负责报名表？";
    faux.setResponses([reply(draft), fauxAssistantMessage("invalid-json")]);
    await assert.rejects(game.speak(prompt, participants), /pi_response_invalid/);
    faux.setResponses([reply(promise), reply("好的。")]);
    const exchange = await game.speak(prompt, participants);
    sourceSequence = exchange.receipt.events.find(e => e.type === "talk.spoke")!.sequence;

    for (const line of extras) {
      faux.setResponses([reply(line)]);
      await game.speak("还有别的安排吗？", [actor]);
    }

    // Both recent dialogue sources are location-scoped. Follow the classmate's scheduled trip.
    const now = game.host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1)!.view().second;
    const midnight = await game.explicit({ id: "time.wait", args: { seconds: String(86_430 - now) } });
    assert.equal(midnight.maintenance.pending, false);
    assert.ok(midnight.receipt.events.some(e => e.type === "clock.day-ended"));
    await game.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
    await game.explicit({ id: "time.continue", args: {} });
  } finally { await game.close(); }

  const resumed = await openPlayerWorld(config, file);
  return { resumed, faux, reply, sourceSequence, outsider, promise, draft };
}

test("reading club: next-day recall after reopening injects only the witness's L1 promise in a new location", async t => {
  const { resumed, faux, reply, sourceSequence, outsider, promise, draft } = await openRecallScenario(t);
  const question = "昨天说的线上表单由谁来建？";
  try {
    assert.equal(resumed.startup.memory.processed, 0);
    const archive = resumed.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
    const diary = resumed.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!;
    assert.ok(!JSON.stringify(archive.read(actor)).includes("松子"));
    assert.ok(!JSON.stringify(diary.read(actor)).includes("松子"));
    assert.ok(!JSON.stringify(diary.read(outsider)).includes("青柠"));
    const sources = archive.read(actor).filter(e => e.sourceSequence === sourceSequence);
    assert.equal(sources.length, 1);
    const [source] = sources;
    assert.equal(source.time?.day, 1);
    assert.equal(object(source.payload).reply, promise);
    assert.ok(!archive.read(outsider).some(e => e.sourceSequence === sourceSequence));
    const entries = diary.read(actor).flatMap(d => d.entries).filter(e => e.evidenceIds.includes(source.id));
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.equal(entry.content, promise);
    const retrieval = resumed.host.service<RetrievalV1>(RETRIEVAL_V1)!;
    const hits = retrieval.recall({ actorId: actor, text: question, day: 1, location: "图书馆", visibleCharacterIds: [actor, outsider] });
    assert.equal(hits.filter(h => h.document.id === entry.id && h.reason === "matched").length, 1);

    async function ask(who: string, text: string) {
      let sent = "";
      faux.setResponses([request => {
        sent = String(request.messages[0].content);
        return reply("让我想想。");
      }]);
      await resumed.speak(text, [who]);
      const rows = sent.trim().split("\n").map(line => JSON.parse(line));
      assert.equal(rows.at(-1).observation.self.id, who);
      assert.ok(!sent.includes("松子"));
      return rows;
    }
    for (const control of [await ask(outsider, question), await ask(actor, "今天说的线上表单由谁来建？")]) {
      assert.ok(!JSON.stringify(control).includes("我负责建立"));
      assert.ok(!JSON.stringify(control).includes("青柠"));
    }
    const rows = await ask(actor, question);
    const matches = rows.filter(row => JSON.stringify(row).includes("青柠"));
    assert.equal(matches.length, 1);
    const [row] = matches;
    assert.equal(row.source, RECALL_CONTEXT_V1);
    assert.equal(row.audience.actorId, actor);
    const memory = JSON.parse(row.text);
    assert.equal(memory.memoryKind, "entry");
    assert.equal(memory.day, 1);
    assert.equal(memory.memoryId, entry.id);
    assert.equal(memory.content, promise);
    assert.deepEqual(memory.evidenceIds, [source.id]);
    const history = resumed.host.history();
    assert.equal(history.filter(e => e.type === "commission.received").length, 1);
    assert.ok(!history.some(e => e.type === "commission.completed" || JSON.stringify(e.payload).includes(draft)));
  } finally { await resumed.close(); }
});

const recallProbes = [
  ["direct", "昨天的线上报名表是谁负责的？"],
  ["paraphrase", "昨天那个登记信息的东西呢？"],
  ["ellipsis", "昨天拜托你的事情怎么样了？"],
  ["promise", "你还记得我们的约定吗？"],
  ["anchor", "昨天读书会的线上表单由谁来建？"],
  ["named-paraphrase", "昨天读书会那个登记信息的东西呢？"],
  ["unrelated", "午饭吃什么？"],
  ["wrong-day", "今天读书会的线上表单由谁来建？"],
  ["outsider", "昨天读书会的线上表单由谁来建？"],
] as const;

const competingMemories = [
  ["sports", "运动会的线上报名表由体育委员负责。"],
  ["card", "办借书证要去前台登记信息。"],
  ["books", "我们约定周五一起去还书。"],
] as const;

for (const mixed of [false, true]) {
  test(`reading club: lexical recall probes (${mixed ? "competing memories" : "baseline"})`, async t => {
    const extras = mixed ? competingMemories.map(([, line]) => line) : [];
    const { resumed, faux, reply, sourceSequence, outsider, promise } = await openRecallScenario(t, extras);
    try {
      const { host } = resumed;
      const archive = host.service<EventEvidenceV2>(EVIDENCE_V2)!;
      const source = archive.read(actor).find(e => e.sourceSequence === sourceSequence)!;
      const entries = host.service<EventDailyMemory>(DAILY_MEMORY_V3)!.read(actor).flatMap(day => day.entries);
      const target = entries.find(e => e.evidenceIds.includes(source.id))!;
      assert.equal(target.content, promise);
      const labels = new Map([[target.id, "club"]]);
      if (mixed) for (const [label, line] of competingMemories) {
        const entry = entries.find(e => e.content === line);
        assert.ok(entry, label);
        labels.set(entry.id, label);
      }

      const speech = host.service<PlayerCapabilityCatalogV1>(PLAYER_CAPABILITY_CATALOG_V1)!.resolve("dialogue.speak")!;
      const recall = host.service<ContextSourceV1>(RECALL_CONTEXT_V1)!;
      const history = host.history();
      const names = (ids: string[]) => ids.map(id => labels.get(id) ?? "other").join(",") || "-";
      for (const [probe, text] of recallProbes) {
        const who = probe === "outsider" ? outsider : actor;
        // Only plan the exchange. No earlier probe can become a cue for the next one.
        let sent = "";
        faux.setResponses([request => {
          sent = String(request.messages[0].content);
          return reply("让我想想。");
        }]);
        await speech.plan({ action: { id: "dialogue.speak", args: {} }, input: text, speech: text,
          recipients: [who], requestId: "probe-" + probe });
        const rows = sent.trim().split("\n").map(line => JSON.parse(line));
        const observation = rows.at(-1).observation;
        assert.equal(observation.self.id, who);
        assert.equal(observation.playerText, text);
        assert.equal(observation.scene.location, "图书馆");
        assert.deepEqual(observation.recentPublicDialogue, []);
        assert.ok(!sent.includes("松子"));
        // Read the same ordered, date-filtered candidates before the builder's final budget.
        const candidates = recall.read({ scope: "actor", actorId: who, playerText: text,
          location: observation.scene.location, visibleCharacterIds: observation.scene.visibleCharacterIds });
        const ranked = candidates.map(f => {
          const { memoryKind, memoryId, evidenceIds } = JSON.parse(f.text);
          if (memoryKind === "evidence") {
            const event = archive.read(who).find(e => evidenceIds.includes(e.id));
            assert.ok(event);
            labels.set(memoryId, "evidence:" + event.sourceType);
          }
          return memoryId as string;
        });
        const injected = rows.filter(r => r.source === RECALL_CONTEXT_V1).map(r => {
          assert.equal(r.audience.actorId, who);
          const memory = JSON.parse(r.text);
          assert.ok(ranked.includes(memory.memoryId));
          if (memory.memoryId === target.id) {
            assert.equal(memory.memoryKind, "entry");
            assert.equal(memory.day, 1);
            assert.equal(memory.content, promise);
            assert.deepEqual(memory.evidenceIds, [source.id]);
          }
          return memory.memoryId as string;
        });
        const rank = ranked.indexOf(target.id) + 1;
        const included = injected.includes(target.id);
        assert.equal(sent.includes("青柠"), included);
        if (probe === "direct") {
          assert.ok(rank > 0 && rank <= 2);
          assert.ok(included);
        }
        if (probe === "anchor") {
          assert.equal(rank, 1);
          assert.ok(included);
        }
        if (probe === "unrelated" || probe === "wrong-day" || probe === "outsider") {
          assert.equal(rank, 0);
          assert.ok(!included);
        }
        if (probe === "outsider" || probe === "wrong-day") {
          assert.ok(!ranked.some(id => entries.some(entry => entry.id === id)));
          for (const line of extras) assert.ok(!sent.includes(line));
        }
        t.diagnostic(`${probe} | club rank=${rank || "-"} | candidates=${names(ranked)} | injected=${names(injected)}`);
      }
      assert.deepEqual(host.history(), history);
    } finally { await resumed.close(); }
  });
}

test("reading club: same-round dialogue rolls back atomically and remains private after reopening", async t => {
  const folder = mkdtempSync(join(tmpdir(), "commission-group-dialogue-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "world.sqlite");
  const faux = fauxProvider({ provider: "commission-dialogue-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const decision = {
    module: piDecision({ provider: faux.provider, mode: "offline" }, true),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" },
  };
  const generator = bind(DAILY_GENERATOR_V3, {
    fits: () => true,
    async generate() { throw Error("test_stays_on_the_same_day"); },
  } satisfies EventDailyGenerator);
  const config = continuousCommissionMemoryCampus(decision, { module: typed, config: null }, {
    generator, reviewer: bind(COGNITION_REVIEW_V4, {}), auditor: bind(IDENTITY_AUDIT_V3, {}),
  });
  type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
  const monitor = "班长", outsider = "管理员", participants = [actor, monitor];
  const prompt = "报名改成线上怎么样？";
  const firstReply = "我可以先建一份线上表单。";
  const secondReply = "好，发出去之前加上报名截止时间。";
  const failedDraft = "这是一句不会保存的报名草案。";
  const utterances = (game: Game) => game.host.service<DialogueTranscriptV1>(DIALOGUE_TRANSCRIPT_V1)!.utterances();
  const evidence = (game: Game, id: string) => game.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read(id);
  const time = (game: Game) => game.host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1)!.view().second;
  const reply = (text: string) => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text } }));
  const inspect = (request: { messages: { content: unknown }[] }) => {
    const rows = String(request.messages[0].content).trimEnd().split("\n").map(line => JSON.parse(line));
    const context = rows.find(row => row.id === "actual-utterances");
    return { observation: rows.at(-1).observation,
      heard: context ? JSON.parse(context.text).recentActualUtterances : [] };
  };
  const oldLines = [
    { speaker: null, text: prompt }, { speaker: actor, text: firstReply }, { speaker: monitor, text: secondReply },
  ];

  const game = await openPlayerWorld(config, file);
  try {
    faux.setResponses([fauxAssistantMessage(JSON.stringify({
      capability: "commission.propose.v1", args: { text: "请帮忙整理读书会报名。" },
    }))]);
    await game.opening!.confirm({ name: "新生", class: "class-a" });
    const registration = await game.explicit({ id: "time.wait", args: { seconds: "4500" } });
    assert.equal(registration.maintenance.gm?.completed, 1);

    const priorHistory = game.host.history(), priorTime = time(game);
    const priorEvidence = evidence(game, actor);
    faux.setResponses([reply(failedDraft), request => {
      const input = inspect(request);
      assert.equal(input.observation.self.id, monitor);
      assert.deepEqual(input.observation.provisionalDialogue, [{ speaker: actor, text: failedDraft }]);
      assert.deepEqual(input.heard, []);
      assert.deepEqual(game.host.history(), priorHistory);
      assert.equal(time(game), priorTime);
      return fauxAssistantMessage("invalid-json");
    }]);
    await assert.rejects(game.speak(prompt, participants), /pi_response_invalid/);
    assert.deepEqual(game.host.history(), priorHistory);
    assert.equal(time(game), priorTime);
    assert.deepEqual(utterances(game), []);
    assert.deepEqual(evidence(game, actor), priorEvidence);

    await assert.rejects(game.speak(prompt, [actor, outsider]), /dialogue_recipient_required/);
    faux.setResponses([request => {
      const input = inspect(request);
      assert.equal(input.observation.self.id, actor);
      assert.equal(input.observation.provisionalDialogue, undefined);
      assert.deepEqual(input.heard, []);
      return reply(firstReply);
    }, request => {
      const input = inspect(request);
      assert.equal(input.observation.self.id, monitor);
      assert.deepEqual(input.observation.provisionalDialogue, [{ speaker: actor, text: firstReply }]);
      assert.deepEqual(game.host.history(), priorHistory);
      return reply(secondReply);
    }]);
    const delivered = await game.speak(prompt, participants);
    assert.deepEqual(delivered.receipt.events.map(event => event.type), ["talk.spoke", "talk.actor-spoke", "clock.advanced"]);
    assert.ok(time(game) > priorTime);
    assert.deepEqual(utterances(game).map(({ speaker, text }) => ({ speaker, text })), oldLines);
    assert.equal(evidence(game, actor).length - priorEvidence.length, 2);
    assert.deepEqual(evidence(game, outsider), []);
  } finally { await game.close(); }

  const resumed = await openPlayerWorld(config, file);
  try {
    assert.deepEqual(utterances(resumed).map(({ speaker, text }) => ({ speaker, text })), oldLines);
    const followUp = "那表单由谁来建？", nextReply = "表单由我来建。";
    faux.setResponses([request => {
      const input = inspect(request);
      assert.equal(input.observation.self.id, actor);
      assert.deepEqual(input.heard, oldLines);
      assert.equal(input.observation.provisionalDialogue, undefined);
      return reply(nextReply);
    }, request => {
      const input = inspect(request);
      assert.equal(input.observation.self.id, monitor);
      assert.deepEqual(input.heard, oldLines);
      assert.deepEqual(input.observation.provisionalDialogue, [{ speaker: actor, text: nextReply }]);
      return reply("我来确认截止时间。");
    }]);
    await resumed.speak(followUp, participants);
    assert.equal(utterances(resumed).filter(line => line.speaker === null && line.text === prompt).length, 1);
    assert.equal(utterances(resumed).filter(line => line.speaker === null && line.text === followUp).length, 1);
    assert.equal(resumed.host.history().some(event => JSON.stringify(event.payload).includes(failedDraft)), false);

    await resumed.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
    await resumed.explicit({ id: "time.continue", args: {} });
    faux.setResponses([request => {
      const input = inspect(request);
      assert.equal(input.observation.self.id, outsider);
      assert.deepEqual(input.heard, []);
      assert.equal(input.observation.provisionalDialogue, undefined);
      const sent = String(request.messages[0].content);
      for (const text of [prompt, firstReply, secondReply, followUp]) assert.ok(!sent.includes(text));
      return reply("需要找什么书？");
    }]);
    await resumed.speak("你好，请问今天几点关门？", [outsider]);
  } finally { await resumed.close(); }
});
