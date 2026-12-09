import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createDeclaredActionSession } from "../src/adapters/declared-player-action.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { boot } from "../src/host/boot.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { ACTIVITY_CLOCK_V1, type ActivityClockV1 } from "../src/sdk/services/activity-clock.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import {
  COGNITION_CHECK_V4, COGNITION_REVIEW_V4, DAILY_GENERATOR_V3, DAILY_MEMORY_V3, IDENTITY_AUDIT_V3,
  type EventCognitionCheck, type EventCognitionReview, type EventDailyGenerator, type EventDailyMemory,
} from "../src/sdk/services/event-consumers.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { DOMAIN_REGISTRY, domainRegistry, type PluginModule, type WorldProfile } from "../src/sdk/index.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../src/sdk/services/dialogue.ts";
import type { WorldMaintenanceService } from "../src/sdk/services/world-maintenance.ts";
import { activityClockWorld } from "../src/worlds/activity-clock-campus.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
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
  return { model: "fixture", answers: { action: { type: "choice", choice, confidence: 1, probabilities }, speech: { type: "boolean", probability: 0 } } };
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
    return { model: "fixture", answers: { action: { type: "choice", choice, confidence: 1, probabilities }, speech: { type: "boolean", probability: 0 } } };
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
