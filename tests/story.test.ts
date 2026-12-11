import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { runStory } from "../src/adapters/story.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { LOCATION_STORY_CONDITION, storyLocationConditions } from "../src/plugins/navigation/story-conditions.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, type PluginModule } from "../src/sdk/index.ts";
import type { PlayerCapabilityV1 } from "../src/sdk/services/player-capability.ts";
import { STORY_V1, type StoryFactsV1, type StoryNode, type StoryV1 } from "../src/sdk/services/story.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../src/sdk/services/story-rules.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";
import { activityClockWorld } from "../src/worlds/activity-clock-campus.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { declaredActionWorld } from "../src/worlds/declared-action-campus.ts";
import { campusOpeningConfig, withWorldOpening } from "../src/worlds/opening-world.ts";
import { groupSettledWorld } from "../src/worlds/settled-campus.ts";
import { campusStoryNodes, withCampusStory, withStoryFlags, withStoryRules, withWorldStory } from "../src/worlds/story-world.ts";

const CAMPUS_FACTS = "world.story-facts.club.v1";
const CLUB_ACTIONS = "world.player-capability.club.v1";
const date = "2025-04-08";
const hour = 3600;
const opening = { name: "新生", class: "class-a" };
const typed = mockTypedDecision(() => { throw Error("test_uses_explicit_actions"); });

function clubFacts(read: (id: string) => void = () => {}, version = "1.0.0"): PluginModule {
  const actions = ["club.sign-in", "club.hand-in"];
  return {
    id: "club-facts-fixture", version, inject: [DOMAIN_REGISTRY, WORLD_CLOCK_V1], provides: [CAMPUS_FACTS, CLUB_ACTIONS],
    apply(ctx) {
      const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
      const domain = domainRegistry(ctx).register({
        namespace: "club", initial: {},
        commands: Object.fromEntries(actions.map(action => [action, state => {
          const id = action.split(".")[1];
          if (Object.hasOwn(object(state), id)) throw Error("club_action_done");
          const { date, time } = clock.view();
          return [{ type: "club.recorded", payload: { id, at: `${date}T${time}` } }];
        }])),
        reducers: { "club.recorded": (state, payload) => ({ ...object(state), [String(object(payload).id)]: object(payload).at }) },
      });
      ctx.effect(() => domain.dispose);
      ctx.provide(CAMPUS_FACTS, { occurredAt(id) {
        read(id);
        const state = object(domain.read());
        return Object.hasOwn(state, id) ? String(state[id]) : null;
      } } satisfies StoryFactsV1);
      ctx.provide(CLUB_ACTIONS, {
        namespaces: ["club"],
        describe: () => actions.map(id => ({ id, description: id, fields: [], speech: "forbid" })),
        validate: action => actions.includes(action.id),
        plan: ({ action }) => ({
          before: [], after: [{ step: { type: action.id, mode: "sync", payload: null }, candidate: null }],
          seconds: 0, minimumSeconds: 0, start: null,
        }),
      } satisfies PlayerCapabilityV1);
    },
  };
}

function profile(start: number, club?: PluginModule) {
  const timed = activityClockWorld(groupSettledWorld(agentCampus, { 教室: { 图书馆: 30 }, 图书馆: { 教室: 40 } }, date, start));
  const plugins = [...timed.plugins, { module: typed, config: null }, ...(club ? [{ module: club, config: null }] : [])];
  return withWorldOpening(declaredActionWorld({ ...timed, plugins }, club ? [CLUB_ACTIONS] : []), campusOpeningConfig);
}

type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const story = (game: Game) => game.host.service<StoryV1>(STORY_V1)!;
const wait = (game: Game, seconds: number) => game.explicit({ id: "time.wait", args: { seconds: String(seconds) } });
const storyEvents = (game: Game) => game.host.history().filter(event => event.type.startsWith("story."));

test("story rules: typed committed flags recover with provenance and combined conditions use the first valid time", async t => {
  const root = mkdtempSync(join(tmpdir(), "world-story-rules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "story.sqlite");
  const base = withStoryFlags(profile(8 * hour, clubFacts()), [
    { id: "ready", kind: "boolean", initial: false },
    { id: "stage", kind: "enum", values: ["waiting", "registered", "done"], initial: "waiting" },
    { id: "points", kind: "number", initial: 0 },
  ], [
    { event: "club.recorded", where: { id: "sign-in" }, flag: "ready", value: true },
    { event: "club.recorded", where: { id: "hand-in" }, flag: "ready", value: false },
    { event: "club.recorded", where: { id: "sign-in" }, flag: "stage", value: "registered" },
    { event: "club.recorded", where: { id: "hand-in" }, flag: "stage", value: "done" },
    { event: "club.recorded", where: { id: "sign-in" }, flag: "points", value: 3 },
  ]);
  const configured = withStoryRules(base, [
    { id: "registration-opportunity", opens: { anchor: "opening", offsetSeconds: 120 }, closes: { anchor: "club-close" },
      when: { all: [
        { opening: "class", equals: "class-a" },
        { not: { flag: "stage", equals: "done" } },
        { any: [{ flag: "ready", equals: true }, { opening: "class", equals: "class-b" }] },
        { flag: "points", atLeast: 2 }, { time: { anchor: "opening", offsetSeconds: 180 } },
      ] } },
    { id: "next", opens: { anchor: "opening" }, when: { node: "registration-opportunity", phase: "triggered" } },
  ], { anchors: { "club-close": `${date}T08:04:00` }, flags: true });
  const game = await openPlayerWorld(configured, path);
  let source = 0;
  try {
    await game.opening!.confirm(opening);
    game.host.execute({ id: "fixture-clock-1", type: "clock.advance", payload: { seconds: 60 } });
    source = game.host.execute({ id: "fixture-sign-in", type: "club.sign-in", payload: null }).events[0].sequence;
    game.host.execute({ id: "fixture-clock-2", type: "clock.advance", payload: { seconds: 240 } });
    game.host.execute({ id: "fixture-hand-in", type: "club.hand-in", payload: null });
    assert.equal(story(game).status("registration-opportunity"), null);
  } finally { await game.close(); }

  const resumed = await openPlayerWorld(configured, path);
  try {
    const flags = resumed.host.service<StoryFlagsV1>(STORY_FLAGS_V1)!;
    assert.deepEqual(flags.changes("ready")[0], { value: true, at: `${date}T08:01:00`, sourceEventId: source, revision: 1 });
    assert.deepEqual(flags.changes("ready").map(row => row.value), [true, false]);
    assert.equal(flags.changes("stage").at(-1)?.value, "done");
    assert.equal(story(resumed).status("registration-opportunity")?.at, `${date}T08:03:00`);
    assert.equal(story(resumed).status("next")?.at, `${date}T08:03:00`);
    assert.equal((await resumed.catchUp()).flags?.processed, 0);
    assert.equal(storyEvents(resumed).length, 2);
  } finally { await resumed.close(); }
});

test("story rules: live location and its negation cannot testify about a closed window", async () => {
  const base = profile(8 * hour);
  const located = { ...base, plugins: [...base.plugins, { module: storyLocationConditions, config: { library: "图书馆" } }] };
  const position = { current: { service: LOCATION_STORY_CONDITION, id: "library" } } as const;
  const game = await openPlayerWorld(withStoryRules(located, [
    { id: "live", opens: { anchor: "opening", offsetSeconds: 600 }, when: position },
    { id: "closed", opens: { anchor: "opening", offsetSeconds: 60 }, closes: { anchor: "opening", offsetSeconds: 120 }, when: { not: position } },
  ], { conditionServices: [LOCATION_STORY_CONDITION] }));
  try {
    await game.opening!.confirm(opening);
    await wait(game, 600);
    assert.equal(story(game).status("closed")?.phase, "expired");
    assert.equal(story(game).status("live"), null);
    await game.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
    await game.explicit({ id: "time.continue", args: {} });
    assert.equal(story(game).status("live")?.at, `${date}T08:10:30`);
  } finally { await game.close(); }
});

test("story rules: malformed expressions, missing sources and dependency cycles reject", async () => {
  const base = profile(8 * hour), opens = `${date}T08:00:00`;
  await assert.rejects(openPlayerWorld(withStoryRules(base, [
    { id: "cycle", opens, when: { not: { node: "cycle", phase: "expired" } } },
  ], {})), /story_catalog_invalid/);
  await assert.rejects(openPlayerWorld(withStoryRules(base, [{ id: "empty", opens, when: { any: [] } }], {})), /story_catalog_invalid/);
  await assert.rejects(openPlayerWorld(withStoryRules(base, [{ id: "missing", opens }], { flags: true })), /plugin_dependency_missing/);
});

test("story: identical catalog at two starts triggers window-crossed nodes and honors explicit opening history", async () => {
  const earlier = withCampusStory(profile(8 * hour));
  const later = withCampusStory(profile(10 * hour));
  assert.deepEqual(earlier.plugins.at(-1)?.config, later.plugins.at(-1)?.config);
  assert.equal(campusStoryNodes.length, 3);
  const young = await openPlayerWorld(earlier), old = await openPlayerWorld(later);
  try {
    assert.deepEqual(storyEvents(young), []);
    await young.opening!.confirm(opening);
    assert.equal(story(young).status("club-room-opens"), null);
    await wait(young, 3 * hour);
    assert.deepEqual(story(young).status("club-room-opens"), {
      id: "club-room-opens", phase: "triggered", at: `${date}T09:00:00`,
    });
    assert.equal(story(young).status("first-commission-arrives")!.at, `${date}T09:10:00`);
    assert.equal(story(young).status("campus-reading-event")!.at, `${date}T10:00:00`);

    await old.opening!.confirm(opening);
    assert.equal(story(old).status("club-room-opens")!.phase, "historical");
    assert.equal(story(old).status("first-commission-arrives")!.at, `${date}T10:00:00`);
    assert.deepEqual(storyEvents(old).map(event => event.type), ["story.historical", "story.triggered", "story.triggered"]);

    const withoutProof = await openPlayerWorld(withWorldStory(profile(10 * hour), [
      { id: "club-room-opens", opens: `${date}T09:00:00`, closes: `${date}T09:15:00` },
    ]));
    try {
      await withoutProof.opening!.confirm(opening);
      assert.equal(story(withoutProof).status("club-room-opens")!.phase, "expired");
    } finally { await withoutProof.close(); }
  } finally { await old.close(); await young.close(); }
});

test("story: only a committed, timely action fact qualifies; completion survives reopening", async t => {
  const root = mkdtempSync(join(tmpdir(), "world-story-facts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "story.sqlite");
  const nodes: StoryNode[] = [{
    id: "commission", opens: `${date}T08:00:00`, closes: `${date}T09:00:00`, openingAnswers: { class: "class-a" },
    requires: [{ service: CAMPUS_FACTS, id: "sign-in" }],
    completion: { service: CAMPUS_FACTS, id: "hand-in" },
  }];
  const configured = withWorldStory(profile(8 * hour, clubFacts()), nodes, [CAMPUS_FACTS]);
  const game = await openPlayerWorld(configured, path);
  try {
    await game.opening!.confirm(opening);
    await game.speak("我已经报到了", ["班长"]);
    assert.equal(story(game).status("commission"), null);
    const result = await game.explicit({ id: "club.sign-in", args: {} });
    assert.equal(result.receipt.events[0].type, "club.recorded");
    assert.equal(result.maintenance.story?.processed, 1);
    assert.equal(story(game).status("commission")!.phase, "triggered");
    await wait(game, hour);
    await game.explicit({ id: "club.hand-in", args: {} });
    assert.equal(story(game).status("commission")!.phase, "completed");
    assert.deepEqual(game.storyNode!("commission"), { id: "commission", eligibility: "completed", lifecycle: null });
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, path);
  try {
    assert.equal(story(resumed).status("commission")!.phase, "completed");
    assert.equal(resumed.startup.story?.processed, 0);
    assert.equal(storyEvents(resumed).length, 2);
  } finally { await resumed.close(); }

  const late = await openPlayerWorld(withWorldStory(profile(8 * hour, clubFacts(undefined, "1.1.0")), nodes, [CAMPUS_FACTS]));
  try {
    await late.opening!.confirm(opening);
    await wait(late, hour);
    await late.explicit({ id: "club.sign-in", args: {} });
    assert.equal(story(late).status("commission")!.phase, "expired");
  } finally { await late.close(); }
});

test("story: bounded batches resume and a 4096-node catalog skips all future fact lookups", async t => {
  const root = mkdtempSync(join(tmpdir(), "world-story-batches-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "story.sqlite");
  let futureReads = 0;
  const configured = withWorldStory(profile(8 * hour, clubFacts(id => { if (id === "future") futureReads++; })), [
    ...Array.from({ length: 40 }, (_, index) => ({ id: `today-${index}`, opens: `${date}T08:00:00` })),
    ...Array.from({ length: 4056 }, (_, index) => ({
      id: `future-${index}`, opens: "2025-04-09T08:00:00", requires: [{ service: CAMPUS_FACTS, id: "future" }],
    })),
  ], [CAMPUS_FACTS]);
  const game = await openPlayerWorld(configured, path);
  try {
    const batch = await game.opening!.confirm(opening);
    assert.deepEqual(batch.maintenance.story, { processed: 32, pending: true, failure: false });
    assert.equal(futureReads, 0);
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, path);
  try {
    assert.deepEqual(resumed.startup.story, { processed: 8, pending: false, failure: false });
    assert.equal(storyEvents(resumed).length, 40);
    const minimalHost = { service: resumed.host.service, execute: resumed.host.execute };
    assert.equal(runStory(minimalHost, AbortSignal.abort()), null);
    for (let turn = 0; turn < 100; turn++) assert.equal(runStory(minimalHost, new AbortController().signal)?.processed, 0);
    assert.equal(futureReads, 0);
  } finally { await resumed.close(); }
});

test("story: a failed commit leaves the player fact recoverable on reopen", async t => {
  const root = mkdtempSync(join(tmpdir(), "world-story-failure-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "story.sqlite");
  let attemptsUntilFailure = 0;
  const module = clubFacts(id => {
    if (id === "sign-in" && attemptsUntilFailure && --attemptsUntilFailure === 0) throw Error("fixture_fact_unavailable");
  });
  const configured = withWorldStory(profile(8 * hour, module), [{
    id: "registration", opens: `${date}T08:00:00`, requires: [{ service: CAMPUS_FACTS, id: "sign-in" }],
  }], [CAMPUS_FACTS]);
  const game = await openPlayerWorld(configured, path);
  try {
    await game.opening!.confirm(opening);
    attemptsUntilFailure = 2;
    const result = await game.explicit({ id: "club.sign-in", args: {} });
    assert.equal(result.receipt.events[0].type, "club.recorded");
    assert.deepEqual(result.maintenance.story, { processed: 0, pending: true, failure: true });
    assert.deepEqual(storyEvents(game), []);
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, path);
  try {
    assert.equal(story(resumed).status("registration")!.phase, "triggered");
    assert.equal(storyEvents(resumed).length, 1);
    assert.equal((await resumed.catchUp()).story?.processed, 0);
  } finally { await resumed.close(); }
});

test("story: cycle, missing fact dependency and invalid time windows reject at mount", async () => {
  const start = profile(8 * hour), opens = `${date}T08:00:00`;
  await assert.rejects(openPlayerWorld(withWorldStory(start, [
    { id: "one", opens, after: ["two"] }, { id: "two", opens, after: ["one"] },
  ])), /story_catalog_invalid/);
  await assert.rejects(openPlayerWorld(withWorldStory(start, [{ id: "one", opens }], [CAMPUS_FACTS])), /plugin_dependency_missing/);
  await assert.rejects(openPlayerWorld(withWorldStory(start, [{ id: "one", opens, closes: opens }])), /story_catalog_invalid/);
});
