import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { createDeclaredActionSession } from "../src/adapters/declared-player-action.ts";
import { boot } from "../src/host/boot.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { CAMPUS_INBOX, ENCOUNTER } from "../src/plugins/campus-opportunities/index.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type WorldProfile } from "../src/sdk/index.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import { GM_V1, type GmV1, type OpportunityProviderV1 } from "../src/sdk/services/gm.ts";
import { GM_QUEUE_V1, type GmQueueV1 } from "../src/sdk/services/gm-queue.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../src/sdk/services/prepared.ts";
import { DECISION_V1, type ActionChoice, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { evidenceCampus } from "../src/worlds/evidence-campus.ts";
import { gmCampus } from "../src/worlds/gm-campus.ts";

type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
type Mode = "send" | "decline" | "fail";
function profile(pick: () => Mode = () => "send") {
  const typed = mockTypedDecision(() => { throw Error("unused"); });
  const decision = { id: "gm-test-decision", version: "1.0.0", inject: [], provides: [DECISION_V1], apply(ctx: Parameters<WorldProfile["plugins"][number]["module"]["apply"]>[0]) {
    ctx.provide(DECISION_V1, { async decide(observation, options): Promise<ActionChoice> {
      if (options.some(option => option.id === "message.send.v1")) {
        assert.equal(observation.self.id, "同桌");
        assert.deepEqual(observation.recentPublicDialogue, []);
        const mode = pick();
        if (mode === "fail") throw Error("test_model_failure");
        return mode === "send" ? { capability: "message.send.v1", args: { text: "明早要一起去图书馆吗？" } } : { capability: "message.decline.v1", args: {} };
      }
      return { capability: "dialogue.speak.v1", args: { text: "你好。" } };
    } } satisfies DecisionV1);
  } };
  return gmCampus(evidenceCampus({ module: decision, config: null }), { module: typed, config: null });
}
const ofType = (game: Game, type: string) => game.host.history().filter(e => e.type === type);
const wait = (game: Game, seconds: number) => game.explicit({ id: "time.wait", args: { seconds: String(seconds) } });
async function move(game: Game, destination: string) {
  await game.explicit({ id: "navigation.move", args: { destination } });
  return game.explicit({ id: "time.continue", args: {} });
}

test("GM campus: optional morning encounter, off-screen commission, evening private message and L0 audiences", async () => {
  const game = await openPlayerWorld(profile());
  try {
    await move(game, "图书馆");
    assert.equal(ofType(game, "encounter.met").length, 1);
    await game.speak("早上好", ["管理员"]);
    await wait(game, 8 * 3600);
    assert.equal(ofType(game, "commission.received").length, 1);
    await move(game, "教室");
    await move(game, "住处");
    const evening = await wait(game, 3 * 3600);
    assert.equal(evening.maintenance.gm?.completed, 1);
    const message = ofType(game, "message.sent")[0];
    const completion = ofType(game, "gm.finished").find(e => e.commandId === message.commandId);
    assert.equal(object(completion!.payload).outcome, "completed");
    assert.equal(game.host.service<{ read(): Json[] }>(CAMPUS_INBOX)!.read().length, 1);
    const evidence = game.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
    assert.ok(evidence.read("管理员").some(e => e.sourceType === "encounter.met"));
    assert.ok(evidence.read("班长").some(e => e.sourceType === "commission.received"));
    assert.ok(evidence.read("同桌").some(e => e.sourceType === "message.sent" && e.time?.day === 1));
    assert.ok(!evidence.read("班长").some(e => e.sourceType === "message.sent"));
    assert.ok(evidence.read("同桌").every(e => !e.sourceType.startsWith("gm.")));
  } finally { await game.close(); }
});

test("GM campus: refusal is terminal for the evening and survives reopening", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gm-decline-")), path = join(dir, "save.sqlite");
  let evaluations = 0;
  const world = profile(() => { evaluations++; return "decline"; });
  try {
    const game = await openPlayerWorld(world, path);
    try {
      await move(game, "住处");
      const turn = await wait(game, 11 * 3600);
      assert.equal(turn.maintenance.gm?.declined, 1);
    } finally { await game.close(); }
    const reopened = await openPlayerWorld(world, path);
    try {
      await wait(reopened, 60);
      assert.equal(evaluations, 1);
      assert.equal(ofType(reopened, "message.sent").length, 0);
    } finally { await reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("GM campus: recover failed scheduling after reopening and expire missed contact windows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gm-retry-")), path = join(dir, "save.sqlite");
  let mode: Mode = "fail";
  const world = profile(() => mode);
  try {
    const game = await openPlayerWorld(world, path);
    try {
      await move(game, "住处");
      const turn = await wait(game, 11 * 3600);
      assert.ok(turn.receipt.events.some(e => e.type === "clock.advanced"));
      assert.equal(turn.maintenance.gm?.failure, true);
      assert.equal(game.host.service<GmV1>(GM_V1)!.pending()?.id, "evening-contact:0");
      assert.equal(ofType(game, "message.sent").length, 0);
    } finally { await game.close(); }
    mode = "send";
    const reopened = await openPlayerWorld(world, path);
    try {
      assert.equal(reopened.startup.gm?.completed, 1);
      assert.equal((await reopened.catchUp()).gm?.completed, 0);
      assert.equal(ofType(reopened, "message.sent").length, 1);
    } finally { await reopened.close(); }

    const skipped = await openPlayerWorld(world);
    try {
      await move(skipped, "住处");
      await wait(skipped, 23 * 3600);
      assert.equal(ofType(skipped, "message.sent").length, 0);
      assert.equal(ofType(skipped, "commission.received").length, 0);
      assert.equal((await skipped.catchUp()).gm?.pending, false);
    } finally { await skipped.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("GM is optional and a cold provider replacement can intentionally leave a scene quiet", async () => {
  const world = profile();
  const bare = { ...world, id: "gm-test-bare", plugins: world.plugins.filter(p => p.module.id !== "gm") };
  const without = await openPlayerWorld(bare);
  try {
    const moved = await move(without, "图书馆");
    assert.equal(moved.maintenance.gm, undefined);
    const spoken = await without.speak("早上好", ["管理员"]);
    assert.ok(spoken.receipt.events.some(e => e.type === "talk.spoke"));
    assert.equal(ofType(without, "encounter.met").length, 0);
  } finally { await without.close(); }

  const quiet: WorldProfile = { ...world, id: "gm-test-quiet", plugins: world.plugins.map(p => p.module.id !== "campus-encounter" ? p : {
    ...p, module: { id: "quiet-encounter", version: "2.0.0", inject: [], provides: [ENCOUNTER], apply(ctx) {
      ctx.provide(ENCOUNTER, {
        command: "quiet.resolve", eventTypes: ["move.arrived", "message.sent"],
        collect(trigger) {
          assert.notEqual(trigger.event.type, "message.sent", "GM-generated effects must not recursively dispatch");
          return [{ id: "ordinary-arrival", opens: 0, expires: 86400, priority: 0, scope: "foreground", payload: null }];
        },
        async decide() { throw Error("must_not_dispatch"); },
      } satisfies OpportunityProviderV1);
    } },
  }) };
  const game = await openPlayerWorld(quiet);
  try {
    assert.equal((await move(game, "图书馆")).maintenance.gm?.completed, 0);
    await move(game, "教室");
    await move(game, "住处");
    await wait(game, 11 * 3600);
    assert.equal(ofType(game, "message.sent").length, 1);
    assert.equal((await game.catchUp()).gm?.failure, false);
  } finally { await game.close(); }
});

test("GM provider replacement: rejected domain transaction leaves schedule recoverable", async () => {
  const base = profile();
  let fail = true;
  const world: WorldProfile = { ...base, plugins: base.plugins.map(p => p.module.id !== "campus-encounter" ? p : {
    config: null, module: {
      id: "weather-encounter-fixture", version: "2.0.0", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY], provides: [ENCOUNTER], apply(ctx) {
        const rain = domainRegistry(ctx).register({ namespace: "rain", initial: null, commands: {}, reducers: {
          "rain.noticed": () => { if (fail) throw Error("fixture_domain_reject"); return true; },
        } });
        ctx.effect(() => rain.dispose);
        const prepared = ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
        ctx.effect(() => prepared.register("rain.resolve", () => [{ type: "rain.noticed", payload: null }]));
        ctx.provide(ENCOUNTER, {
          command: "rain.resolve", eventTypes: ["move.arrived"],
          collect() { return [{ id: "rain-on-arrival", opens: 0, expires: 86400, priority: 20, scope: "foreground", payload: null }]; },
          async decide() { return { kind: "complete", candidate: null }; },
        } satisfies OpportunityProviderV1);
      },
    },
  }) };
  const game = await openPlayerWorld(world);
  try {
    const arrival = await move(game, "图书馆");
    assert.equal(arrival.maintenance.gm?.failure, true);
    assert.equal(ofType(game, "move.arrived").length, 1);
    assert.equal(ofType(game, "rain.noticed").length, 0);
    assert.equal(ofType(game, "gm.finished").length, 0);
    fail = false;
    assert.equal((await game.catchUp()).gm?.completed, 1);
    assert.equal(ofType(game, "rain.noticed")[0].commandId, ofType(game, "gm.finished")[0].commandId);
  } finally { await game.close(); }
});

test("GM ingests every same-source opportunity, keeps background independent, and resumes the foreground budget on reopen", async t => {
  const dir = mkdtempSync(join(tmpdir(), "gm-multi-")), path = join(dir, "save.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const outcome of ["decline", "fail"] as const) {
    const base = profile();
    const world: WorldProfile = { ...base, plugins: base.plugins.map(p => p.module.id !== "campus-encounter" ? p : {
      config: null, module: {
        id: "multi-encounter-fixture", version: "1", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY], provides: [ENCOUNTER], apply(ctx) {
          const domain = domainRegistry(ctx).register({ namespace: "multi", initial: null, commands: {}, reducers: { "multi.done": (_s, p) => p } });
          ctx.effect(() => domain.dispose);
          const prepared = ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
          ctx.effect(() => prepared.register("multi.resolve", (_s, p) => [{ type: "multi.done", payload: p }]));
          ctx.provide(ENCOUNTER, {
            command: "multi.resolve", eventTypes: ["move.arrived"],
            collect() { return [
              { id: "first", opens: 0, expires: 86400, priority: 30, scope: "foreground", payload: "first" },
              { id: "second", opens: 0, expires: 86400, priority: 20, scope: "foreground", payload: "second" },
              { id: "background", opens: 0, expires: 86400, priority: 10, scope: "background", payload: "background" },
            ]; },
            async decide(op) {
              if (op.id !== "first") return { kind: "complete", candidate: null };
              if (outcome === "fail") throw Error("fixture_failure");
              return { kind: "decline" };
            },
          } satisfies OpportunityProviderV1);
        },
      },
    }) };
    const save = `${path}-${outcome}`;
    const game = await openPlayerWorld(world, save);
    try {
      const turn = await move(game, "图书馆");
      assert.equal(turn.maintenance.gm?.failure, outcome === "fail");
      assert.equal(turn.maintenance.gm?.declined, Number(outcome === "decline"));
      assert.equal(turn.maintenance.gm?.pending, true);
      assert.deepEqual(ofType(game, "multi.done").map(e => e.payload), ["background"]);
    } finally { await game.close(); }
    const reopened = await openPlayerWorld(world, save);
    try {
      assert.deepEqual(ofType(reopened, "multi.done").map(e => e.payload), ["background", "second"]);
      assert.notEqual(ofType(reopened, "multi.done")[0].commandId, ofType(reopened, "multi.done")[1].commandId);
      const queue = reopened.host.service<GmQueueV1>(GM_QUEUE_V1)!.queued();
      assert.deepEqual(queue.map(op => [op.id, op.attempts]), outcome === "fail" ? [["first", 1]] : []);
      assert.equal((await reopened.catchUp()).gm?.completed, 0);
      assert.equal(ofType(reopened, "multi.done").length, 2);
    } finally { await reopened.close(); }
  }
});

test("GM resumes a V0.1 single-pending save without collecting the source again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gm-legacy-")), path = join(dir, "save.sqlite");
  const world = profile();
  const old: WorldProfile = { ...world, plugins: world.plugins.map(p => p.module.id !== "gm" ? p : { ...p, module: {
    id: p.module.id, version: p.module.version, inject: [DOMAIN_REGISTRY], provides: [], apply(ctx) {
      const domain = domainRegistry(ctx).register({ namespace: "gm", initial: { cursor: 0, pending: null, resolved: {} }, commands: {
        "gm.schedule": (_s, payload) => [{ type: "gm.scheduled", payload }],
      }, reducers: { "gm.scheduled": (s, payload) => ({ ...object(s), pending: payload }) } });
      ctx.effect(() => domain.dispose);
    },
  } }) };
  try {
    const host = await boot(old, path), session = createDeclaredActionSession(host);
    try {
      await session.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
      const arrival = await session.explicit({ id: "time.continue", args: {} });
      const source = arrival.receipt.events.find(e => e.type === "move.arrived")!.sequence;
      host.execute({ id: `gm:schedule:${source}`, type: "gm.schedule", payload: {
        id: "arrival:0", provider: ENCOUNTER, source, opens: 28800, expires: 36000, priority: 10, scope: "foreground", payload: null,
      } });
    } finally { session.close(); await host.close(); }
    const game = await openPlayerWorld(world, path);
    try {
      assert.equal(game.startup.gm?.completed, 1);
      assert.equal(ofType(game, "gm.ingested").length, 0);
      assert.equal(ofType(game, "encounter.met").length, 1);
      assert.equal((await game.catchUp()).gm?.completed, 0);
    } finally { await game.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
