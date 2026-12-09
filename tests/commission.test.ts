import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { COMMISSION_BOARD_V1, COMMISSION_FACTS_V1, type CommissionBoardV1 } from "../src/sdk/services/commission.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import { STORY_V1, type StoryFactsV1, type StoryV1 } from "../src/sdk/services/story.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { commissionCampus } from "../src/worlds/commission-campus.ts";

function profile(decide: DecisionV1["decide"], version = "1.0.0") {
  const module: PluginModule = {
    id: "fixture-commission-decision", version, inject: [], provides: [DECISION_V1],
    apply(ctx) { ctx.provide(DECISION_V1, { decide }); },
  };
  return commissionCampus({ module, config: null },
    { module: mockTypedDecision(() => { throw Error("explicit_test_only"); }), config: null });
}

type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const progress = (game: Game) => game.host.service<StoryV1>(STORY_V1)!.status("reading-list-request");
const board = (game: Game) => game.host.service<CommissionBoardV1>(COMMISSION_BOARD_V1)!.known();
const opening = (game: Game) => game.opening!.confirm({ name: "新生", class: "class-b" });
const wait = (game: Game, seconds: number) => game.explicit({ id: "time.wait", args: { seconds: String(seconds) } });
const act = (game: Game, id: string) => game.explicit({ id, args: {} });
const events = (game: Game, type: string) => game.host.history().filter(event => event.type === type);

async function move(game: Game, destination: string) {
  await game.explicit({ id: "navigation.move", args: { destination } });
  await act(game, "time.continue");
}

test("story commission: NPC can deliver off-screen, discovery and completion survive next-day SQLite reopen", async t => {
  const root = mkdtempSync(join(tmpdir(), "world-commission-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "world.sqlite");
  let asked = 0;
  const configured = profile(async (observation, actions) => {
    asked++;
    assert.equal(observation.self.id, "班长");
    assert.deepEqual(observation.scene.visibleCharacterIds, ["班长", "同桌"]);
    assert.match(observation.playerText, /玩家没有发言/);
    assert.deepEqual(actions.map(action => action.id), ["commission.propose.v1", "commission.decline.v1"]);
    return { capability: "commission.propose.v1", args: { text: "能帮忙整理报名表吗？" } };
  });
  const game = await openPlayerWorld(configured, file);
  try {
    await opening(game);
    await wait(game, 4200);
    assert.equal(progress(game)?.phase, "triggered");
    assert.equal(asked, 1);
    assert.equal(board(game), null);
    assert.equal(events(game, "commission.received").length, 1);
    await assert.rejects(act(game, "commission.inspect"), /player_action_invalid/);
    assert.equal(game.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read("管理员").some(row => row.sourceType === "commission.received"), false);
    assert.equal(game.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read("同桌").some(row => row.sourceType === "commission.received"), true);
    await wait(game, 86400);
  } finally { await game.close(); }

  const resumed = await openPlayerWorld(configured, file);
  try {
    assert.equal(board(resumed), null);
    await move(resumed, "教室");
    await assert.rejects(act(resumed, "commission.accept"), /player_action_invalid/);
    await act(resumed, "commission.inspect");
    assert.equal(board(resumed)?.stage, "seen");
    assert.equal(board(resumed)?.receivedAt, "2025-04-08T09:10:00");
    assert.equal(board(resumed)?.request, "能帮忙整理报名表吗？");
    await act(resumed, "commission.accept");
    await assert.rejects(act(resumed, "commission.submit"), /player_action_invalid/);
    await move(resumed, "图书馆");
    await act(resumed, "commission.prepare");
    await move(resumed, "教室");
    await act(resumed, "commission.submit");
    assert.equal(board(resumed)?.stage, "completed");
    assert.equal(progress(resumed)?.phase, "completed");
    assert.equal(events(resumed, "commission.received").length, 1);
    assert.equal(events(resumed, "commission.completed").length, 1);
    assert.equal(asked, 1);
  } finally { await resumed.close(); }
});

test("story commission: replacement agent can decline, and a missed window invokes no agent", async () => {
  let asked = 0;
  const configured = profile(async () => {
    asked++;
    return { capability: "commission.decline.v1", args: { text: "我今天自己处理。" } };
  }, "1.1.0");
  const game = await openPlayerWorld(configured);
  const skipped = await openPlayerWorld(configured);
  try {
    await opening(game);
    await wait(game, 4200);
    await game.catchUp();
    assert.equal(asked, 1);
    assert.equal(events(game, "commission.declined").length, 1);
    assert.equal(events(game, "commission.received").length, 0);
    const facts = game.host.service<StoryFactsV1>(COMMISSION_FACTS_V1)!;
    assert.equal(facts.occurredAt("reading-list-declined"), "2025-04-08T09:10:00");
    assert.equal(facts.occurredAt("reading-list-received"), null);
    assert.equal(progress(game)?.phase, "triggered");
    assert.equal(board(game), null);

    await opening(skipped);
    await wait(skipped, 8 * 3600);
    assert.equal(asked, 1);
    assert.equal(events(skipped, "commission.received").length, 0);
  } finally { await skipped.close(); await game.close(); }
});

test("story commission: failed inference retries the durable opportunity after reopen", async t => {
  const root = mkdtempSync(join(tmpdir(), "world-commission-retry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "world.sqlite");
  let fail = true;
  const configured = profile(async () => {
    if (fail) throw Error("fixture_agent_unavailable");
    return { capability: "commission.propose.v1", args: { text: "请帮忙整理。" } };
  });
  const game = await openPlayerWorld(configured, file);
  try {
    await opening(game);
    assert.equal((await wait(game, 4200)).maintenance.gm?.failure, true);
    assert.equal(events(game, "commission.received").length, 0);
    assert.equal(events(game, "gm.deferred").length, 1);
  } finally { await game.close(); }
  fail = false;
  const resumed = await openPlayerWorld(configured, file);
  try {
    assert.equal(events(resumed, "commission.received").length, 1);
    assert.equal((await resumed.catchUp()).gm?.completed, 0);
    assert.equal(events(resumed, "commission.received").length, 1);
  } finally { await resumed.close(); }
});
