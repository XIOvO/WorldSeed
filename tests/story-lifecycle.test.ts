import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { runSchedule } from "../src/adapters/schedule.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { upgradeStorySave } from "../src/adapters/story-save-upgrade.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { object, type PluginModule, type WorldProfile } from "../src/sdk/index.ts";
import { OPENING_STORY_FACTS, openingStoryFacts } from "../src/plugins/opening/story-facts.ts";
import { storyPlugin } from "../src/plugins/story/index.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import { OPENING_CONTEXT_V1 } from "../src/sdk/services/opening.ts";
import { COMMISSION_OPPORTUNITY_V1, COMMISSION_RESOLVE } from "../src/sdk/services/commission.ts";
import type { OpportunityProviderV1 } from "../src/sdk/services/gm.ts";
import { STORY_V1, type StoryV1 } from "../src/sdk/services/story.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../src/sdk/services/story-rules.ts";
import { STORY_LIFECYCLE_TICK, STORY_LIFECYCLE_V1, STORY_OFFER_READY, STORY_OUTCOMES_V1, type StoryLifecycleV1 } from "../src/sdk/services/story-lifecycle.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { UNIFIED_STORY_INGEST, UNIFIED_STORY_OFFER_READY, UNIFIED_STORY_V1, type UnifiedStoryV1 } from "../src/sdk/services/unified-story.ts";
import { flaggedCommissionCampus, lifecycleCommissionCampus } from "../src/worlds/commission-campus.ts";
import { withGm } from "../src/worlds/gm-campus.ts";
import { withStoryFlags, withStoryRules, withUnifiedStory } from "../src/worlds/story-world.ts";

type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const node = "reading-list-request";
const retryAt = "2025-04-09T09:10:00";
const propose = { capability: "commission.propose.v1", args: { text: "请帮忙整理读书会报名表。" } };
const defer = { capability: "commission.defer.v1", args: { text: "明天再和同桌商量。" } };
const start = (game: Game) => game.opening!.confirm({ name: "新生", class: "class-b" });
const act = (game: Game, id: string, args: Record<string, string> = {}) => game.explicit({ id, args });
const wait = (game: Game, seconds: number) => act(game, "time.wait", { seconds: String(seconds) });
const status = (game: Game, id = node) => game.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.status(id);
const events = (game: Game, type: string) => game.host.history().filter(event => event.type === type);
const story = (game: Game) => game.host.service<StoryV1>(STORY_V1)!;
const unified = (game: Game) => game.host.service<UnifiedStoryV1>(UNIFIED_STORY_V1)!.status(node);

function profile(decide: DecisionV1["decide"], id = node, build = lifecycleCommissionCampus) {
  const module: PluginModule = {
    id: "lifecycle-fixture-agent", version: "1.0.0", inject: [], provides: [DECISION_V1],
    apply(ctx) { ctx.provide(DECISION_V1, { decide }); },
  };
  return build({ module, config: null },
    { module: mockTypedDecision(() => { throw Error("fixture_explicit_only"); }), config: null }, id);
}

function save(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "world-story-lifecycle-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "world.sqlite");
}

async function move(game: Game, destination: string) {
  await act(game, "navigation.move", { destination });
  await act(game, "time.continue");
}

function withCommissionFlag(base: WorldProfile, count: number, followup?: OpportunityProviderV1) {
  const prior = base.plugins.find(entry => entry.module.id === "story")!;
  const opportunity = base.plugins.find(entry => entry.module.provides.includes(COMMISSION_OPPORTUNITY_V1))!;
  const catalog = object(prior.config).nodes as unknown as Parameters<typeof withStoryRules>[1];
  const withoutStory = { ...base, plugins: base.plugins.filter(entry => entry !== prior && entry !== opportunity && entry.module.id !== "gm") };
  const flagged = withStoryFlags(withoutStory, [
    { id: "request-received", kind: "boolean", initial: false },
    ...(followup ? [{ id: "story-signal", kind: "boolean", initial: false } as const] : []),
  ], [
    { event: "commission.received", flag: "request-received", value: true },
    ...(followup ? [{ event: "story.triggered", flag: "story-signal", value: true }] : []),
  ]);
  const ruled = withStoryRules(flagged, [...catalog, ...Array.from({ length: count }, (_, i) => ({
    id: `follow-up-${i}`, opens: "2025-04-08T09:10:00", when: { flag: "request-received", equals: true },
  }))], { flags: true }, [STORY_OUTCOMES_V1]);
  const configured = { ...ruled, plugins: [...ruled.plugins, opportunity] };
  const name = "world.opportunity.flag-followup.v1";
  if (!followup) return withUnifiedStory(withGm(configured, [COMMISSION_OPPORTUNITY_V1]));
  const module: PluginModule = {
    id: "fixture-flag-followup", version: "1.0.0", inject: [], provides: [name],
    apply(ctx) { ctx.provide(name, followup); },
  };
  return withUnifiedStory(withGm({ ...configured, plugins: [...configured.plugins, { module, config: null }] },
    [COMMISSION_OPPORTUNITY_V1, name]));
}

test("maintenance delivers a committed GM fact to Flag and Story in the same player action", async () => {
  const game = await openPlayerWorld(withCommissionFlag(profile(async () => propose), 1));
  try {
    await start(game);
    const result = await wait(game, 4200);
    const flag = game.host.service<StoryFlagsV1>(STORY_FLAGS_V1)!.changes("request-received");
    assert.deepEqual(flag.map(change => change.sourceEventId), [events(game, "commission.received")[0].sequence]);
    assert.equal(story(game).status("follow-up-0")?.phase, "triggered");
    assert.equal(result.maintenance.flags?.processed, 1);
    assert.equal(result.maintenance.pending, false);
    assert.equal((await game.catchUp()).flags?.processed, 0);
  } finally { await game.close(); }
});

test("maintenance reports a bounded post-GM Story backlog and completes it on SQLite reopen", async t => {
  const configured = withCommissionFlag(profile(async () => propose), 33), file = save(t);
  const game = await openPlayerWorld(configured, file);
  try {
    await start(game);
    const result = await wait(game, 4200);
    assert.equal(result.maintenance.flags?.processed, 1);
    assert.deepEqual(result.maintenance.story, { processed: 33, pending: true, failure: false });
    assert.equal(result.maintenance.pending, true);
    assert.equal(story(game).status("follow-up-31")?.phase, "triggered");
    assert.equal(story(game).status("follow-up-32"), null);
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, file);
  try {
    assert.equal(story(resumed).status("follow-up-32")?.phase, "triggered");
    assert.equal(resumed.startup.pending, false);
    assert.equal(events(resumed, "commission.received").length, 1);
    assert.equal(resumed.host.service<StoryFlagsV1>(STORY_FLAGS_V1)!.changes("request-received").length, 1);
  } finally { await resumed.close(); }
});

test("maintenance leaves a newly triggered GM opportunity for the next dispatch pass", async () => {
  let decisions = 0;
  const followup: OpportunityProviderV1 = {
    eventTypes: ["story.triggered"], command: COMMISSION_RESOLVE,
    collect({ event, now }) {
      if (object(object(event.payload).progress).id !== "follow-up-0") return [];
      return [{ id: "flag-follow-up", opens: now, expires: now + 30, priority: 1, scope: "foreground", payload: null }];
    },
    async decide() { decisions++; return { kind: "decline" }; },
  };
  const game = await openPlayerWorld(withCommissionFlag(profile(async () => propose), 1, followup));
  try {
    await start(game);
    const result = await wait(game, 4200);
    assert.equal(story(game).status("follow-up-0")?.phase, "triggered");
    assert.equal(result.maintenance.gm?.pending, true);
    assert.equal(result.maintenance.flags?.pending, true);
    assert.equal(result.maintenance.pending, true);
    assert.equal(decisions, 0);
    const resumed = await game.catchUp();
    assert.equal(resumed.gm?.declined, 1);
    assert.equal(resumed.flags?.processed, 1);
    assert.equal(resumed.pending, false);
    assert.equal(decisions, 1);
  } finally { await game.close(); }
});

test("unified story records qualification directly and settles both phases in one SQLite namespace", async t => {
  const file = save(t), configured = withUnifiedStory(profile(async () => propose));
  const game = await openPlayerWorld(configured, file);
  try {
    await start(game);
    assert.deepEqual(unified(game), { phase: "pending" });
    await wait(game, 4200);
    assert.equal(unified(game).phase, "active");
    assert.equal(unified(game).triggeredAt, "2025-04-08T09:10:00");
    assert.equal(unified(game).startedAt, "2025-04-08T09:10:00");
    assert.equal(events(game, UNIFIED_STORY_OFFER_READY).length, 1);
    assert.equal(events(game, STORY_OFFER_READY).length, 0);
    assert.equal(events(game, "story.lifecycle-ingested").length, 1);
    await move(game, "教室");
    await act(game, "commission.inspect");
    await act(game, "commission.accept");
    await move(game, "图书馆");
    await act(game, "commission.prepare", { mode: "online" });
    await move(game, "教室");
    await act(game, "commission.submit");
    assert.equal(unified(game).phase, "resolved");
    assert.equal(unified(game).outcome?.key, "online-form-adopted");
    assert.equal(unified(game).endedAt, unified(game).outcome?.resolvedAt);
    assert.equal(story(game).status("reading-list-online-review")?.phase, "triggered");
  } finally { await game.close(); }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT value FROM state WHERE namespace='story-life'").get(), undefined);
    const state = JSON.parse(String(db.prepare("SELECT value FROM state WHERE namespace='story'").get()?.value));
    assert.equal(state.version, 1);
    assert.equal(state.nodes[node].phase, "resolved");
    assert.equal(Object.hasOwn(state.nodes[node], "eligible"), false);
  } finally { db.close(); }
  const resumed = await openPlayerWorld(configured, file);
  try {
    assert.equal(unified(resumed).phase, "resolved");
    assert.equal(events(resumed, "commission.completed").length, 1);
  } finally { await resumed.close(); }
});

test("old save upgrades into a fresh copy and restarts the original queued GM opportunity", async t => {
  let fail = true, calls = 0;
  const source = profile(async () => {
    calls++;
    if (fail) throw Error("fixture_agent_offline");
    return propose;
  });
  const original = save(t), copy = `${original}.unified`;
  const legacy = await openPlayerWorld(source, original);
  let history: ReturnType<Game["host"]["history"]>;
  try {
    await start(legacy);
    assert.equal((await wait(legacy, 4200)).maintenance.gm?.failure, true);
    history = legacy.host.history();
    assert.equal(history.filter(event => event.type === STORY_OFFER_READY).length, 1);
  } finally { await legacy.close(); }
  const bytes = readFileSync(original);
  const { profile: target } = await upgradeStorySave(original, copy, source);
  await assert.rejects(upgradeStorySave(original, copy, source), /story_upgrade_output_exists/);
  assert.deepEqual(readFileSync(original), bytes);
  const booted = await openPlayerWorld(source, original);
  try { assert.equal(status(booted).offered, true); }
  finally { await booted.close(); }
  fail = false;
  const migrated = await openPlayerWorld(target, copy);
  try {
    assert.equal(unified(migrated).phase, "active");
    assert.equal(unified(migrated).startedAt, "2025-04-08T09:10:00");
    assert.deepEqual(migrated.host.history().slice(0, history.length), history);
    assert.equal(events(migrated, UNIFIED_STORY_OFFER_READY).length, 0);
    assert.equal(events(migrated, "commission.received").length, 1);
    const attempts = calls;
    await migrated.catchUp();
    assert.equal(calls, attempts);
  } finally { await migrated.close(); }
});

test("unified story keeps world deferral, reopens it, and invalidates from a committed independent fulfillment", async t => {
  let offered = 0;
  const configured = withUnifiedStory(profile(async () => { offered++; return defer; }));
  const file = save(t), game = await openPlayerWorld(configured, file);
  try {
    await start(game);
    await wait(game, 4200);
    assert.equal(unified(game).phase, "deferred");
    assert.equal(unified(game).progress?.retryAt, retryAt);
    game.host.execute({ id: "fixture:unified-independent", type: "commission.settle-externally", payload: null });
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, file);
  try {
    await wait(resumed, 86400);
    assert.equal(unified(resumed).phase, "invalidated");
    assert.equal(unified(resumed).outcome?.key, "already-completed");
    assert.equal(events(resumed, UNIFIED_STORY_OFFER_READY).length, 1);
    assert.equal(offered, 1);
  } finally { await resumed.close(); }
});

test("upgrade rejects a contradictory snapshot and keeps the old file and output path intact", async t => {
  const source = profile(async () => propose), file = save(t), output = `${file}.unified`;
  const game = await openPlayerWorld(source, file);
  try { await start(game); }
  finally { await game.close(); }
  const db = new DatabaseSync(file);
  try {
    db.prepare("UPDATE state SET value=? WHERE namespace='story-life'").run(JSON.stringify({ cursor: 5, nodes: {} }));
  } finally { db.close(); }
  const before = readFileSync(file);
  await assert.rejects(upgradeStorySave(file, output, source), /story_upgrade_conflict:journal_snapshot/);
  assert.deepEqual(readFileSync(file), before);
  assert.equal(existsSync(output), false);
});

test("upgrade aborts publication when a copy write fails after the first mutation", async t => {
  const source = profile(async () => propose), file = save(t), output = `${file}.unified`;
  const game = await openPlayerWorld(source, file);
  try { await start(game); }
  finally { await game.close(); }
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TRIGGER fixture_upgrade_failure BEFORE DELETE ON state WHEN OLD.namespace='story-life' BEGIN SELECT RAISE(ABORT, 'fixture_upgrade_interrupted'); END");
  } finally { db.close(); }
  const before = readFileSync(file);
  await assert.rejects(upgradeStorySave(file, output, source), /fixture_upgrade_interrupted/);
  assert.deepEqual(readFileSync(file), before);
  assert.equal(existsSync(output), false);
});

test("unified lifecycle rolls back a rejected ingest batch and treats repeats as idempotent", async () => {
  const configured = withUnifiedStory(profile(async () => { throw Error("fixture_agent_offline"); }));
  const game = await openPlayerWorld(configured);
  try {
    await start(game);
    await wait(game, 4200);
    const fact = game.host.execute({ id: "fixture:fulfill", type: "commission.settle-externally", payload: null }).events[0];
    const { sequence, type, payload } = fact;
    const item = { sequence, type, payload };
    const cursor = game.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.cursor();
    assert.throws(() => game.host.execute({ id: "fixture:bad-batch", type: UNIFIED_STORY_INGEST, payload: [item, item] }),
      /story_lifecycle_source_invalid/);
    assert.equal(unified(game).phase, "pending");
    assert.equal(game.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.cursor(), cursor);
    const command = { id: "fixture:valid-batch", type: UNIFIED_STORY_INGEST, payload: [item] };
    const receipt = game.host.execute(command);
    assert.deepEqual(game.host.execute(command), receipt);
    await game.catchUp();
    assert.equal(unified(game).phase, "invalidated");
    assert.deepEqual(unified(game).outcome?.evidenceIds, [sequence]);
    assert.equal(events(game, "story.lifecycle-ingested").length, 1);
    assert.equal(events(game, "commission.received").length, 0);
  } finally { await game.close(); }
});

const archiveTime = "2025-04-08T09:10:00";
const archived = { service: OPENING_STORY_FACTS, id: "reading-list-requested" } as const;
const historyNote = "你亲眼见到小学读书会的报名表委托。";
const followsHistory = "reading-list-reunion";
const factServices = [OPENING_STORY_FACTS, STORY_OUTCOMES_V1] as const;

function timelineProfile(decide: DecisionV1["decide"], period: "primary" | "high-school"): WorldProfile {
  const base = profile(decide);
  const late = period === "high-school";
  return {
    id: `reading-list-${period}`,
    plugins: base.plugins.flatMap((entry): WorldProfile["plugins"][number][] => {
      if (entry.module.id === "day-clock" || entry.module.id === "event-time") {
        return [{ ...entry, config: { ...object(entry.config), date: late ? "2030-04-08" : "2025-04-08" } }];
      }
      if (entry.module.id === "world-opening") return [{ ...entry, config: {
        title: late ? "高中报到" : "小学报到",
        fields: [
          { id: "name", label: "姓名", kind: "text", maxLength: 24 },
          { id: "archive", label: "档案记载", kind: "choice", options: [
            { id: "recorded", label: "有记载的时间线" }, { id: "unconfirmed", label: "无记载的时间线" },
          ] },
        ],
        actors: ["班长", "同桌"],
        starts: [
          { when: { archive: "recorded" }, location: "教室", grants: late ? [{ actor: "同桌", text: historyNote }] : [] },
          { when: { archive: "unconfirmed" }, location: "教室", grants: [] },
        ],
      } }];
      if (entry.module.id !== "story") return [entry];
      const catalog = object(entry.config).nodes;
      assert(Array.isArray(catalog));
      const rules = {};
      return [
        { module: openingStoryFacts, config: { [archived.id]: { at: archiveTime, when: { archive: "recorded" } } } },
        { module: storyPlugin(factServices, rules), config: {
          factServices: [...factServices], rules,
          nodes: [
            ...catalog.map(row => {
              const definition = object(row);
              return definition.id === node ? { ...definition, history: archived } : definition;
            }),
            { id: followsHistory, opens: "2030-04-08T08:00:00", requires: [archived] },
            { id: "story-phase-completed-only", opens: archiveTime, when: { node, phase: "completed" } },
          ],
        } },
      ];
    }),
  };
}

test("migration recovers a historical node from the journal and the fresh unified profile expires only an unconfirmed node", async t => {
  const source = timelineProfile(async () => { throw Error("fixture_unexpected_offer"); }, "high-school");
  const file = save(t), output = `${file}.unified`;
  const old = await openPlayerWorld(source, file);
  try {
    // Reproduce the legacy inconsistency with its real reducers before Story confirms the opening.
    old.host.execute({ id: "fixture:legacy-early-tick", type: STORY_LIFECYCLE_TICK, payload: { id: node } });
    await old.opening!.confirm({ name: "新生", archive: "recorded" });
    assert.equal(story(old).status(node)?.phase, "historical");
    assert.equal(status(old).phase, "expired");
  } finally { await old.close(); }
  const { profile: target, recoveredHistoricalNodes } = await upgradeStorySave(file, output, source);
  assert.deepEqual(recoveredHistoricalNodes, [node]);
  const migrated = await openPlayerWorld(target, output), fresh = await openPlayerWorld(target);
  try {
    assert.deepEqual(unified(migrated), { phase: "historical", historicalAt: archiveTime });
    assert.equal(events(migrated, "story-life.closed").length, 1);
    assert.equal(events(migrated, UNIFIED_STORY_OFFER_READY).length, 0);
    await fresh.opening!.confirm({ name: "新生", archive: "unconfirmed" });
    assert.equal(unified(fresh).phase, "expired");
    assert.equal(unified(fresh).historicalAt, undefined);
    assert.equal(unified(fresh).triggeredAt, undefined);
    assert.equal(events(fresh, UNIFIED_STORY_OFFER_READY).length, 0);
  } finally { await fresh.close(); await migrated.close(); }
});

test("same-node openings: primary start plays the opportunity and follows the committed outcome", async t => {
  let calls = 0;
  const configured = timelineProfile(async () => { calls++; return propose; }, "primary");
  const file = save(t);
  const game = await openPlayerWorld(configured, file);
  try {
    await game.opening!.confirm({ name: "新生", archive: "recorded" });
    assert.equal(story(game).status(node), null);
    assert.equal(status(game).phase, "pending");
    assert.deepEqual(game.storyNode!(node), { id: node, eligibility: "pending", lifecycle: "pending" });
    assert.throws(() => game.storyNode!("unknown-node"), /story_node_unknown/);
    await wait(game, 4199);
    assert.equal(calls, 0);
    await wait(game, 1);
    assert.equal(calls, 1);
    assert.equal(status(game).phase, "active");
    assert.deepEqual(game.storyNode!(node), { id: node, eligibility: "triggered", lifecycle: "active" });
    assert.equal(story(game).status("reading-list-paper-archive"), null);
    await act(game, "commission.inspect");
    await act(game, "commission.accept");
    await move(game, "图书馆");
    await act(game, "commission.prepare", { mode: "paper" });
    await move(game, "教室");
    await act(game, "commission.submit");
    assert.equal(status(game).outcome?.key, "paper-form-completed");
    assert.equal(story(game).status("reading-list-paper-archive")?.phase, "triggered");
    assert.equal(story(game).status("reading-list-online-review"), null);
    assert.deepEqual(game.storyNode!("reading-list-paper-archive"), {
      id: "reading-list-paper-archive", eligibility: "triggered", lifecycle: null,
    });
    assert.equal(story(game).status("story-phase-completed-only"), null);
    const beforeQuery = game.host.history().at(-1)?.sequence;
    assert.deepEqual(game.storyNode!(node), {
      id: node, eligibility: "triggered", lifecycle: "resolved", outcome: status(game).outcome,
    });
    assert.equal(game.host.history().at(-1)?.sequence, beforeQuery);
    assert.equal(events(game, "story.historical").length, 0);
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, file);
  try {
    assert.equal(status(resumed).phase, "resolved");
    assert.equal(resumed.storyNode!(node).outcome?.key, "paper-form-completed");
    assert.equal(events(resumed, "commission.completed").length, 1);
    assert.equal(events(resumed, STORY_OFFER_READY).length, 1);
    assert.equal(calls, 1);
  } finally { await resumed.close(); }
});

for (const archive of ["recorded", "unconfirmed"] as const) {
  test(`same-node openings: high-school start with archive ${archive}`, async t => {
    const known = archive === "recorded";
    let calls = 0;
    const decide = async () => { calls++; return propose; };
    const configured = timelineProfile(decide, "high-school");
    assert.deepEqual(configured.plugins.find(entry => entry.module.id === "story")?.config,
      timelineProfile(decide, "primary").plugins.find(entry => entry.module.id === "story")?.config);
    const file = save(t);
    const game = await openPlayerWorld(configured, file);
    try { await game.opening!.confirm({ name: "新生", archive }); }
    finally { await game.close(); }
    const resumed = await openPlayerWorld(configured, file);
    try {
      const phase = known ? "historical" : "expired";
      assert.equal(story(resumed).status(node)?.phase, phase);
      assert.equal(status(resumed).phase, phase);
      assert.equal(resumed.storyNode!(node).eligibility, phase);
      assert.equal(resumed.storyNode!(node).lifecycle, phase);
      assert.equal(status(resumed).attempt, 0);
      if (known) {
        assert.equal(story(resumed).status(node)?.at, archiveTime);
        assert.equal(status(resumed).outcome, undefined);
      }
      assert.equal(story(resumed).status(followsHistory)?.phase ?? null, known ? "triggered" : null);
      assert.equal(story(resumed).status("reading-list-paper-archive"), null);
      const context = resumed.host.service<ContextSourceV1>(OPENING_CONTEXT_V1)!;
      const read = (actorId: string) => context.read({ scope: "actor", actorId, location: "教室",
        visibleCharacterIds: ["同桌", "班长"], playerText: "" });
      assert.equal(read("同桌").some(fragment => fragment.text.includes(historyNote)), known);
      assert.deepEqual(read("班长"), []);
      assert.deepEqual(context.read({ scope: "public" }), []);
      await resumed.catchUp();
      assert.equal(calls, 0);
      assert.equal(events(resumed, STORY_OFFER_READY).length, 0);
      assert.equal(events(resumed, "commission.received").length, 0);
      assert.equal(events(resumed, `story.${phase}`).length, 1);
    } finally { await resumed.close(); }
  });
}

test("story lifecycle: authored deferral survives reopening and only reoffers when due", async t => {
  let calls = 0;
  const configured = profile(async (_observation, choices) => {
    calls++;
    assert.equal(choices.some(choice => choice.id === defer.capability), calls === 1);
    return calls === 1 ? defer : propose;
  });
  const file = save(t);
  const game = await openPlayerWorld(configured, file);
  try {
    await start(game);
    assert.equal(status(game).phase, "pending");
    await wait(game, 4200);
    assert.equal(status(game).phase, "deferred");
    assert.deepEqual(game.storyNode!(node), { id: node, eligibility: "triggered", lifecycle: "deferred" });
    assert.equal(status(game).retryAt, retryAt);
    assert.equal(events(game, "gm.deferred").length, 0);
    assert.equal(events(game, "commission.deferred").length, 1);
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, file);
  try {
    assert.equal(status(resumed).retryAt, retryAt);
    await wait(resumed, 86399);
    assert.equal(calls, 1);
    await wait(resumed, 1);
    assert.equal(calls, 2);
    assert.equal(status(resumed).phase, "active");
    assert.equal(status(resumed).attempt, 2);
    assert.equal(events(resumed, "commission.received").length, 1);
  } finally { await resumed.close(); }
});

test("story lifecycle: another actor settling the task during deferral invalidates it", async t => {
  let calls = 0;
  const configured = profile(async () => { calls++; return defer; });
  const file = save(t);
  const game = await openPlayerWorld(configured, file);
  try {
    await start(game);
    await wait(game, 4200);
    game.host.execute({ id: "fixture:admin-organizes-registration", type: "commission.settle-externally", payload: null });
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, file);
  try {
    const [fact] = events(resumed, "commission.fulfilled-elsewhere");
    assert.deepEqual(status(resumed), { phase: "invalidated", attempt: 1, outcome: {
      key: "already-completed", summary: "报名表已由其他人整理", evidenceIds: [fact.sequence], resolvedAt: "2025-04-08T09:10:00",
    } });
    await wait(resumed, 86400);
    assert.equal(calls, 1);
    assert.equal(events(resumed, STORY_OFFER_READY).length, 1);
    assert.equal(events(resumed, "commission.received").length, 0);
  } finally { await resumed.close(); }
});

test("story lifecycle: temporary actor absence leaves the node pending without using an attempt", async () => {
  let calls = 0;
  const base = profile(async () => { calls++; return propose; });
  const configured = { ...base, plugins: base.plugins.map(entry => entry.module.id === "world-schedule" ? {
    ...entry, config: { notices: [], trips: [
      { id: "monitor-library", actor: "班长", from: "教室", to: "图书馆", at: 9 * 3600 },
      { id: "monitor-return", actor: "班长", from: "图书馆", to: "教室", at: 9 * 3600 + 15 * 60 },
    ] },
  } : entry) };
  const game = await openPlayerWorld(configured);
  try {
    await start(game);
    await wait(game, 4200);
    assert.equal(status(game).phase, "pending");
    assert.equal(status(game).attempt, 0);
    assert.equal(events(game, STORY_OFFER_READY).length, 0);
    assert.equal(calls, 0);
    await wait(game, 340);
    assert.equal(status(game).phase, "active");
    assert.equal(status(game).attempt, 1);
    assert.equal(calls, 1);
  } finally { await game.close(); }
});

for (const { mode, key, branch, other } of [
  { mode: "paper", key: "paper-form-completed", branch: "paper-archive", other: "online-review" },
  { mode: "online", key: "online-form-adopted", branch: "online-review", other: "paper-archive" },
]) {
  test(`story lifecycle: ${mode} completion has distinct follow-up after reopening`, async t => {
    // The online fixture replaces the authored node ID through profile configuration.
    const id = mode === "online" ? "club-registration" : node;
    let calls = 0;
    const configured = profile(async () => { calls++; return propose; }, id);
    const file = save(t);
    const game = await openPlayerWorld(configured, file);
    try {
      await start(game);
      await wait(game, 4200);
      assert.equal(status(game, id).phase, "active");
      await move(game, "教室");
      await act(game, "commission.inspect");
      await act(game, "commission.accept");
      assert.equal(status(game, id).outcome, undefined);
    } finally { await game.close(); }
    const resumed = await openPlayerWorld(configured, file);
    let outcomeBeforeUpgrade: ReturnType<typeof status>["outcome"];
    try {
      assert.equal(status(resumed, id).phase, "active");
      await move(resumed, "图书馆");
      await assert.rejects(act(resumed, "commission.prepare", { mode: "invented" }), /player_action_invalid/);
      await act(resumed, "commission.prepare", { mode });
      await move(resumed, "教室");
      await act(resumed, "commission.submit");
      const outcome = status(resumed, id).outcome!;
      outcomeBeforeUpgrade = outcome;
      const completed = events(resumed, "commission.completed");
      assert.equal(completed.length, 1);
      assert.equal(calls, 1);
      assert.equal(status(resumed, id).phase, "resolved");
      assert.equal(outcome.key, key);
      assert.deepEqual(outcome.evidenceIds, [completed[0].sequence]);
      const story = resumed.host.service<StoryV1>(STORY_V1)!;
      assert.equal(story.status(`reading-list-${branch}`)?.phase, "triggered");
      assert.equal(story.status(`reading-list-${other}`), null);
    } finally { await resumed.close(); }
    if (mode === "paper") {
      const output = `${file}.unified`;
      const { profile: target } = await upgradeStorySave(file, output, configured);
      const migrated = await openPlayerWorld(target, output);
      try {
        assert.equal(unified(migrated).phase, "resolved");
        assert.deepEqual(unified(migrated).outcome, outcomeBeforeUpgrade);
        assert.equal(unified(migrated).startedAt, "2025-04-08T09:10:00");
        assert.equal(events(migrated, "commission.completed").length, 1);
        assert.equal(calls, 1);
      } finally { await migrated.close(); }
    }
  });
}

test("story lifecycle: model failure only retries GM and an elapsed deadline cannot issue a new offer", async t => {
  let calls = 0, fail = true;
  const configured = profile(async () => {
    calls++;
    if (fail) throw Error("model_unavailable");
    return propose;
  });
  const file = save(t);
  const game = await openPlayerWorld(configured, file);
  try {
    await start(game);
    assert.equal((await wait(game, 4200)).maintenance.gm?.failure, true);
    assert.equal(status(game).phase, "pending");
    assert.equal(status(game).outcome, undefined);
    assert.equal(events(game, "gm.deferred").length, 1);
    assert.equal(events(game, "commission.deferred").length, 0);
    assert.equal(events(game, "commission.received").length, 0);
  } finally { await game.close(); }
  fail = false;
  const resumed = await openPlayerWorld(configured, file);
  try {
    await resumed.catchUp();
    assert.equal(calls, 2);
    assert.equal(status(resumed).phase, "active");
    assert.equal(events(resumed, STORY_OFFER_READY).length, 1);
    assert.equal(events(resumed, "commission.received").length, 1);
    await move(resumed, "教室");
    await act(resumed, "commission.inspect");
    await act(resumed, "commission.accept");
    await wait(resumed, 86400);
    await wait(resumed, 86400);
    await wait(resumed, 7 * 3600);
    assert.equal(status(resumed).phase, "expired");
    await move(resumed, "图书馆");
    await assert.rejects(act(resumed, "commission.prepare", { mode: "paper" }), /player_action_invalid/);
    assert.equal(events(resumed, "commission.completed").length, 0);
    assert.equal(calls, 2);
  } finally { await resumed.close(); }
});

for (const outcome of ["paper", "online", "elsewhere"] as const) {
  test(`registration Flag drives unified Story through SQLite reopen and ${outcome} outcome`, async t => {
    let calls = 0;
    const configured = profile(async () => ++calls === 1 ? defer : propose, node, flaggedCommissionCampus);
    const file = save(t);
    const flags = (game: Game) => game.host.service<StoryFlagsV1>(STORY_FLAGS_V1)!;
    const flag = "registration-open";
    const noticeAt = "2025-04-08T09:15:00";
    let noticeSequence: number;
    const game = await openPlayerWorld(configured, file);
    try {
      await start(game);
      assert.equal(flags(game).definition(flag)?.initial, false);
      await wait(game, 4200);
      assert.equal(events(game, "schedule.opened").length, 1);
      assert.equal(object(events(game, "schedule.opened")[0].payload).id, "notice:reading-room");
      assert.equal(story(game).status(node), null);
      assert.deepEqual(flags(game).changes(flag), []);
      assert.equal(calls, 0);

      game.host.execute({ id: "fixture:reach-registration-notice", type: "clock.advance", payload: { seconds: 300 } });
      runSchedule(game.host, new AbortController().signal);
      const announcement = events(game, "schedule.opened").find(event =>
        object(event.payload).id === "notice:reading-list-registration");
      assert.ok(announcement);
      noticeSequence = announcement.sequence;
      assert.deepEqual(flags(game).changes(flag), []);
      assert.equal(story(game).status(node), null);
    } finally { await game.close(); }

    const deferred = await openPlayerWorld(configured, file);
    try {
      assert.deepEqual(flags(deferred).changes(flag), [
        { value: true, at: noticeAt, sourceEventId: noticeSequence, revision: 1 },
      ]);
      assert.equal(story(deferred).status(node)?.at, noticeAt);
      assert.equal(status(deferred).phase, "deferred");
      assert.equal(status(deferred).retryAt, retryAt);
      assert.equal(events(deferred, UNIFIED_STORY_OFFER_READY).length, 1);
      assert.equal(calls, 1);
      if (outcome === "elsewhere") {
        deferred.host.execute({ id: "fixture:external-registration", type: "commission.settle-externally", payload: null });
      }
    } finally { await deferred.close(); }

    const resumed = await openPlayerWorld(configured, file);
    try {
      assert.equal(flags(resumed).changes(flag).length, 1);
      assert.equal(events(resumed, "story.triggered").length, 1);
      await wait(resumed, 86099);
      assert.equal(calls, 1);
      assert.equal(status(resumed).phase, outcome === "elsewhere" ? "invalidated" : "deferred");
      await wait(resumed, 1);
      if (outcome === "elsewhere") {
        const [fact] = events(resumed, "commission.fulfilled-elsewhere");
        assert.equal(status(resumed).outcome?.key, "already-completed");
        assert.deepEqual(status(resumed).outcome?.evidenceIds, [fact.sequence]);
        assert.equal(events(resumed, UNIFIED_STORY_OFFER_READY).length, 1);
        assert.equal(events(resumed, "commission.received").length, 0);
        assert.equal(story(resumed).status("reading-list-online-review"), null);
        assert.equal(story(resumed).status("reading-list-paper-archive"), null);
      } else {
        assert.equal(calls, 2);
        assert.equal(status(resumed).phase, "active");
        await move(resumed, "教室");
        await act(resumed, "commission.inspect");
        await act(resumed, "commission.accept");
        await move(resumed, "图书馆");
        await act(resumed, "commission.prepare", { mode: outcome });
        await move(resumed, "教室");
        await act(resumed, "commission.submit");

        const [fact] = events(resumed, "commission.completed");
        const online = outcome === "online";
        assert.equal(status(resumed).outcome?.key, online ? "online-form-adopted" : "paper-form-completed");
        assert.deepEqual(status(resumed).outcome?.evidenceIds, [fact.sequence]);
        assert.equal(resumed.storyNode!(node).eligibility, "triggered");
        assert.equal(resumed.storyNode!(node).lifecycle, "resolved");
        assert.equal(story(resumed).status("reading-list-online-review")?.phase ?? null, online ? "triggered" : null);
        assert.equal(story(resumed).status("reading-list-paper-archive")?.phase ?? null, online ? null : "triggered");
        assert.equal(events(resumed, UNIFIED_STORY_OFFER_READY).length, 2);
      }
      const before = resumed.host.history().length;
      await resumed.catchUp();
      assert.equal(resumed.host.history().length, before);
    } finally { await resumed.close(); }

    const finished = await openPlayerWorld(configured, file);
    try {
      assert.equal(status(finished).phase, outcome === "elsewhere" ? "invalidated" : "resolved");
      assert.equal(flags(finished).changes(flag).length, 1);
      const terminalFacts = events(finished, outcome === "elsewhere" ? "commission.fulfilled-elsewhere" : "commission.completed");
      assert.equal(terminalFacts.length, 1);
      assert.deepEqual(status(finished).outcome?.evidenceIds, [terminalFacts[0].sequence]);
      assert.equal(calls, outcome === "elsewhere" ? 1 : 2);
    } finally { await finished.close(); }
  });
}
