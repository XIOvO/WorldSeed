import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { NPC_NAVIGATION_V1, type NpcNavigationV1 } from "../src/sdk/services/schedule.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../src/sdk/services/dialogue.ts";
import { activityClockWorld } from "../src/worlds/activity-clock-campus.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { declaredActionWorld } from "../src/worlds/declared-action-campus.ts";
import { scheduledCampus, withWorldSchedule } from "../src/worlds/scheduled-campus.ts";
import { groupSettledWorld } from "../src/worlds/settled-campus.ts";

const actor = "班长";
const typed = mockTypedDecision(() => { throw Error("test_uses_explicit_actions"); });
const base = declaredActionWorld(activityClockWorld(groupSettledWorld({ ...agentCampus, plugins: [...agentCampus.plugins, { module: typed, config: null }] },
  { "教室": { "图书馆": 30 }, "图书馆": { "教室": 40 } })));
const profile = scheduledCampus(base);
type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const wait = (game: Game, n: number) => game.explicit({ id: "time.wait", args: { seconds: String(n) } });
const actorPosition = (game: Game) => game.host.service<NpcNavigationV1>(NPC_NAVIGATION_V1)!.position(actor);
const playerPosition = (game: Game) => game.host.service<LocationV1>(LOCATION_V1)!.current();
const facts = (game: Game) => game.host.history().filter(e => ["move.npc-departed", "move.npc-arrived", "schedule.opened"].includes(e.type)).map(e => [e.type, e.payload]);

test("campus schedules converge for small steps and a jump, with an independent in-transit position", async () => {
  const gradual = await openPlayerWorld(profile), jumped = await openPlayerWorld(profile);
  try {
    await wait(gradual, 20 * 60);
    assert.match(actorPosition(gradual)!, /^travel:/);
    assert.ok(!gradual.host.service<DialogueV1>(DIALOGUE_V1)!.available().includes(actor));
    await wait(gradual, 30);
    assert.equal(actorPosition(gradual), "图书馆");
    await wait(gradual, 40 * 60 - 30);
    assert.equal((await wait(jumped, 3600)).maintenance.schedule?.processed, 3);
    assert.deepEqual(facts(gradual), facts(jumped));
    assert.deepEqual(facts(jumped).map(([kind]) => kind), ["move.npc-departed", "move.npc-arrived", "schedule.opened"]);
    assert.equal(actorPosition(jumped), "图书馆");
    assert.equal(playerPosition(jumped), "教室");
    await jumped.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
    await jumped.explicit({ id: "time.continue", args: {} });
    assert.ok(jumped.host.service<DialogueV1>(DIALOGUE_V1)!.available().includes(actor));
  } finally { await gradual.close(); await jumped.close(); }
});

test("schedule crosses midnight and a saved checkpoint prevents duplicate mandatory events", async t => {
  const dir = mkdtempSync(join(tmpdir(), "world-schedule-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "save.sqlite");
  const overnight = withWorldSchedule(base, {
    notices: [{ id: "evening", title: "晚间通知", at: 23 * 3600 }, { id: "morning", title: "次日通知", at: 86400 + 3600 }],
    trips: [{ id: "overnight", actor, from: "教室", to: "图书馆", at: 86400 - 10 }],
  });
  const game = await openPlayerWorld(overnight, file);
  try {
    await wait(game, 86400 - 8 * 3600);
    assert.match(actorPosition(game)!, /^travel:/);
    assert.deepEqual(facts(game).map(([kind]) => kind), ["schedule.opened", "move.npc-departed"]);
  } finally { await game.close(); }
  const reopened = await openPlayerWorld(overnight, file);
  try {
    assert.equal(reopened.startup.schedule?.processed, 0);
    await wait(reopened, 3600);
    assert.equal(actorPosition(reopened), "图书馆");
    assert.deepEqual(facts(reopened).map(([kind]) => kind), ["schedule.opened", "move.npc-departed", "move.npc-arrived", "schedule.opened"]);
    assert.equal((await reopened.catchUp()).schedule?.processed, 0);
  } finally { await reopened.close(); }
});

test("the schedule can be omitted and another authored configuration reuses the same scheduler", async () => {
  const bare = await openPlayerWorld(base);
  const renamed = await openPlayerWorld(withWorldSchedule(base, { trips: [], notices: [{ id: "test", title: "测试公告", at: 28801 }] }));
  try {
    assert.equal((await wait(bare, 1)).maintenance.schedule, undefined);
    assert.equal((await wait(renamed, 1)).maintenance.schedule?.processed, 1);
    assert.deepEqual(facts(renamed)[0][1], { id: "notice:test", title: "测试公告", at: 28801 });
  } finally { await bare.close(); await renamed.close(); }
});
