import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import { OPENING_CONTEXT_V1 } from "../src/sdk/services/opening.ts";
import { STORY_V1, type StoryV1 } from "../src/sdk/services/story.ts";
import { STORY_LIFECYCLE_V1, STORY_OFFER_READY, type StoryLifecycleV1 } from "../src/sdk/services/story-lifecycle.ts";
import { UNIFIED_STORY_OFFER_READY } from "../src/sdk/services/unified-story.ts";
import { DECISION_V1 } from "../src/sdk/services/turn.ts";
import { commissionCampus } from "../src/worlds/commission-campus.ts";
import { oregairuSchool, unifiedOregairuSchool } from "../src/worlds/oregairu-school.ts";

const decision: PluginModule = {
  id: "school-test-decision", version: "1.0.0", inject: [], provides: [DECISION_V1],
  apply(ctx) { ctx.provide(DECISION_V1, { decide: () => { throw Error("fixture_unexpected_model"); } }); },
};
const interpreter = mockTypedDecision(() => { throw Error("fixture_explicit_only"); });
const decisionEntry = { module: decision, config: null };
const interpreterEntry = { module: interpreter, config: null };
const profile = (start: Parameters<typeof oregairuSchool>[2]) =>
  oregairuSchool(decisionEntry, interpreterEntry, start);
type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const node = "primary-school-exclusion";
const teacher = "值日老师";
const student = "雪之下雪乃";
const start = (game: Game, relationship = "childhood-friend") => game.opening!.confirm({ name: "新生", relationship });
const act = (game: Game, id: string, args: Record<string, string> = {}) => game.explicit({ id, args });
const wait = (game: Game, seconds: number) => act(game, "time.wait", { seconds: String(seconds) });
const story = (game: Game) => game.host.service<StoryV1>(STORY_V1)!;
const lifecycle = (game: Game) => game.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.status(node);
const events = (game: Game, type: string) => game.host.history().filter(event => event.type === type);

async function move(game: Game, destination: string) {
  await act(game, "navigation.move", { destination });
  await act(game, "time.continue");
}

function save(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "world-oregairu-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return join(folder, "world.sqlite");
}

test("Oregairu school node: early start opens on location and a committed report enables the later meeting after reopen", async t => {
  const configured = profile("primary"), file = save(t);
  const game = await openPlayerWorld(configured, file);
  try {
    await start(game);
    assert.equal(story(game).status(node), null);
    await wait(game, 20 * 60);
    assert.equal(story(game).status(node)?.phase, "triggered");
    assert.equal(lifecycle(game).phase, "pending");
    await assert.rejects(act(game, "school-support.report"), /player_action_invalid/);
    await move(game, "走廊");
    assert.equal(lifecycle(game).phase, "active");
    assert.match(game.list().find(row => row.id === "school-support.ask")!.description, /值日名单.+旧友/);
    const evidence = game.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
    assert.equal(evidence.read(student).filter(row => row.sourceType === "school-support.noticed").length, 1);
    assert.equal(evidence.read(teacher).filter(row => row.sourceType === "school-support.noticed").length, 0);
    await act(game, "school-support.ask");
    await move(game, "办公室");
    await act(game, "school-support.report");
    const [fact] = events(game, "school-support.report-accepted");
    assert.equal(lifecycle(game).outcome?.key, "teacher-accepted");
    assert.deepEqual(lifecycle(game).outcome?.evidenceIds, [fact.sequence]);
    assert.equal(story(game).status("teacher-follow-up"), null);
    await assert.rejects(act(game, "school-support.meet"), /player_action_invalid/);
  } finally { await game.close(); }

  const reopened = await openPlayerWorld(configured, file);
  try {
    await wait(reopened, 20 * 60);
    assert.equal(story(reopened).status("teacher-follow-up")?.at, "2011-05-16T15:40:00");
    await act(reopened, "school-support.meet");
    assert.equal(story(reopened).status("teacher-follow-up")?.phase, "completed");
    assert.equal(events(reopened, "school-support.meeting-held").length, 1);
    assert.equal(events(reopened, STORY_OFFER_READY).length, 1);
    assert.equal(events(reopened, "school-support.report-accepted").length, 1);
    await assert.rejects(act(reopened, "school-support.report"), /player_action_invalid/);
    await assert.rejects(act(reopened, "school-support.meet"), /player_action_invalid/);
  } finally { await reopened.close(); }
});

for (const variant of ["high-school-known", "high-school-unconfirmed"] as const) {
  test(`Oregairu school node: ${variant} persists without creating an offer or teacher result`, async t => {
    const known = variant === "high-school-known";
    const configured = profile(variant), file = save(t);
    assert.deepEqual(configured.plugins.find(entry => entry.module.id === "story")?.config,
      profile("primary").plugins.find(entry => entry.module.id === "story")?.config);
    const opened = await openPlayerWorld(configured, file);
    try { await start(opened); }
    finally { await opened.close(); }
    const game = await openPlayerWorld(configured, file);
    try {
      assert.equal(lifecycle(game).phase, known ? "historical" : "expired");
      const context = game.host.service<ContextSourceV1>(OPENING_CONTEXT_V1)!;
      function canRecall(actorId: string) {
        return context.read({ scope: "actor", actorId, location: "走廊",
          visibleCharacterIds: [student, teacher], playerText: "" }).some(fragment => fragment.text.includes("经历过同学的排挤"));
      }
      assert.equal(canRecall(student), known);
      assert.equal(canRecall(teacher), false);
      await move(game, "走廊");
      assert.equal(events(game, STORY_OFFER_READY).length, 0);
      assert.equal(story(game).status("teacher-follow-up"), null);
      assert.equal(game.list().some(action => action.id.startsWith("school-support.")), false);
    } finally { await game.close(); }
  });
}

test("Oregairu school node: a classmate can support privately without creating a teacher meeting", async () => {
  const base = profile("primary");
  const upgraded = { ...base, plugins: base.plugins.map(entry => entry.module.id === "school-support"
    ? { ...entry, module: { ...entry.module, version: "1.1.0" } } : entry) };
  const game = await openPlayerWorld(upgraded);
  try {
    await start(game, "classmate");
    await move(game, "走廊");
    await wait(game, 20 * 60);
    assert.match(game.list().find(row => row.id === "school-support.ask")!.description, /询问她/);
    await act(game, "school-support.ask");
    await act(game, "school-support.accompany");
    await wait(game, 20 * 60);
    assert.equal(lifecycle(game).outcome?.key, "private-support");
    assert.equal(story(game).status("teacher-follow-up"), null);
  } finally { await game.close(); }
});

test("Oregairu school node: its missing capability rejects the new profile and an unrelated world still plays", async () => {
  const base = profile("primary");
  await assert.rejects(openPlayerWorld({ ...base, plugins: base.plugins.filter(entry => entry.module.id !== "school-support") }),
    /plugin_dependency_missing/);
  const game = await openPlayerWorld(commissionCampus(decisionEntry, interpreterEntry));
  try {
    await game.opening!.confirm({ name: "新生", class: "class-a" });
    await wait(game, 60);
    assert.equal(game.list().some(row => row.id.startsWith("school-support.")), false);
  } finally { await game.close(); }
});

for (const variant of ["primary", "high-school-known", "high-school-unconfirmed"] as const) {
  test(`unified Oregairu story: ${variant} preserves the opening timeline`, async t => {
    const configured = unifiedOregairuSchool(decisionEntry, interpreterEntry, variant);
    const file = save(t);
    const game = await openPlayerWorld(configured, file);
    try {
      await start(game);
      if (variant === "primary") {
        await wait(game, 20 * 60);
        await move(game, "走廊");
        assert.equal(lifecycle(game).phase, "active");
        await act(game, "school-support.ask");
        await move(game, "办公室");
        await act(game, "school-support.report");
      }
    } finally { await game.close(); }
    const resumed = await openPlayerWorld(configured, file);
    try {
      const phase = variant === "primary" ? "triggered" : variant === "high-school-known" ? "historical" : "expired";
      assert.equal(story(resumed).status(node)?.phase, phase);
      assert.equal(lifecycle(resumed).phase, variant === "primary" ? "resolved" : phase);
      assert.equal(events(resumed, UNIFIED_STORY_OFFER_READY).length, variant === "primary" ? 1 : 0);
      assert.equal(events(resumed, STORY_OFFER_READY).length, 0);
      if (variant === "primary") {
        const [report] = events(resumed, "school-support.report-accepted");
        const view = resumed.storyNode!(node);
        assert.equal(view.eligibility, "triggered");
        assert.equal(view.lifecycle, "resolved");
        assert.equal(view.outcome?.key, "teacher-accepted");
        assert.deepEqual(view.outcome?.evidenceIds, [report.sequence]);
        await wait(resumed, 20 * 60);
        assert.equal(story(resumed).status("teacher-follow-up")?.phase, "triggered");
        await act(resumed, "school-support.meet");
        assert.equal(story(resumed).status("teacher-follow-up")?.phase, "completed");
      } else {
        assert.equal(story(resumed).status("teacher-follow-up"), null);
        assert.equal(events(resumed, "story.lifecycle-ingested").length, 0);
      }
    } finally { await resumed.close(); }
  });
}
