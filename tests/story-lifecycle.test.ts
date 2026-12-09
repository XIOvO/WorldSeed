import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { object, type PluginModule, type WorldProfile } from "../src/sdk/index.ts";
import { OPENING_STORY_FACTS, openingStoryFacts } from "../src/plugins/opening/story-facts.ts";
import { storyPlugin } from "../src/plugins/story/index.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import { OPENING_CONTEXT_V1 } from "../src/sdk/services/opening.ts";
import { STORY_V1, type StoryV1 } from "../src/sdk/services/story.ts";
import { STORY_LIFECYCLE_V1, STORY_OFFER_READY, STORY_OUTCOMES_V1, type StoryLifecycleV1 } from "../src/sdk/services/story-lifecycle.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { lifecycleCommissionCampus } from "../src/worlds/commission-campus.ts";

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

function profile(decide: DecisionV1["decide"], id = node) {
  const module: PluginModule = {
    id: "lifecycle-fixture-agent", version: "1.0.0", inject: [], provides: [DECISION_V1],
    apply(ctx) { ctx.provide(DECISION_V1, { decide }); },
  };
  return lifecycleCommissionCampus({ module, config: null },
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
      return [
        { module: openingStoryFacts, config: { [archived.id]: { at: archiveTime, when: { archive: "recorded" } } } },
        { module: storyPlugin(factServices), config: {
          factServices: [...factServices],
          nodes: [
            ...catalog.map(row => {
              const definition = object(row);
              return definition.id === node ? { ...definition, history: archived } : definition;
            }),
            { id: followsHistory, opens: "2030-04-08T08:00:00", requires: [archived] },
          ],
        } },
      ];
    }),
  };
}

test("same-node openings: primary start plays the opportunity and follows the committed outcome", async t => {
  let calls = 0;
  const configured = timelineProfile(async () => { calls++; return propose; }, "primary");
  const file = save(t);
  const game = await openPlayerWorld(configured, file);
  try {
    await game.opening!.confirm({ name: "新生", archive: "recorded" });
    assert.equal(story(game).status(node), null);
    assert.equal(status(game).phase, "pending");
    await wait(game, 4199);
    assert.equal(calls, 0);
    await wait(game, 1);
    assert.equal(calls, 1);
    assert.equal(status(game).phase, "active");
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
    assert.equal(events(game, "story.historical").length, 0);
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(configured, file);
  try {
    assert.equal(status(resumed).phase, "resolved");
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
    try {
      assert.equal(status(resumed, id).phase, "active");
      await move(resumed, "图书馆");
      await assert.rejects(act(resumed, "commission.prepare", { mode: "invented" }), /player_action_invalid/);
      await act(resumed, "commission.prepare", { mode });
      await move(resumed, "教室");
      await act(resumed, "commission.submit");
      const outcome = status(resumed, id).outcome!;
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
