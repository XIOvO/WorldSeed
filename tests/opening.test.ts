import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createOpeningSession } from "../src/adapters/opening.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { boot } from "../src/host/boot.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { CONTEXT_V1, type ContextV1 } from "../src/sdk/services/context.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import { OPENING_CONFIRM, OPENING_PLACE } from "../src/sdk/services/opening.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { activityClockWorld } from "../src/worlds/activity-clock-campus.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { declaredActionWorld } from "../src/worlds/declared-action-campus.ts";
import { campusOpeningConfig, openingCampus, openingVillage, withWorldOpening } from "../src/worlds/opening-world.ts";
import { campus } from "../src/worlds/profiles.ts";
import { groupSettledWorld } from "../src/worlds/settled-campus.ts";

test("opening: distinct world forms validate conditional fields and choose real starting locations", async () => {
  const school = await boot(openingCampus), village = await boot(openingVillage), legacy = await boot(campus);
  try {
    const schoolOpening = createOpeningSession(school)!, villageOpening = createOpeningSession(village)!;
    assert.equal(createOpeningSession(legacy), undefined);
    assert.deepEqual(schoolOpening.form().fields.map(field => field.id), ["name", "class"]);
    assert.deepEqual(villageOpening.form().fields[2].visibleWhen, { role: "artisan" });
    assert.throws(() => villageOpening.preview({ name: "旅人", role: "traveler", trade: "potter" }), /opening_answers_invalid/);
    assert.throws(() => villageOpening.preview({ name: "工匠", role: "artisan" }), /opening_answers_invalid/);
    assert.throws(() => schoolOpening.preview({ name: "新生", class: "class-a", location: "图书馆" }), /opening_answers_invalid/);
    assert.deepEqual(village.history(), []);

    const traveler = { name: "行舟", role: "traveler" };
    assert.equal(villageOpening.preview(traveler).location, "旅馆");
    assert.equal(villageOpening.preview({ name: "工匠", role: "artisan", trade: "potter" }).location, "广场");
    villageOpening.confirm(traveler);
    assert.deepEqual(villageOpening.current(), { answers: traveler, location: "旅馆", date: "2025-08-12", time: "15:00:00" });
    assert.equal(village.service<LocationV1>(LOCATION_V1)!.current(), "旅馆");
    assert.equal(schoolOpening.current(), null);
  } finally { await legacy.close(); await village.close(); await school.close(); }
});

test("opening: cancellation and second owner failure roll back placement; confirmation replays across SQLite reopen", async t => {
  const dir = mkdtempSync(join(tmpdir(), "world-opening-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "campus.sqlite");
  const first = await boot(openingCampus, file);
  const answers = { name: "新生", class: "class-b" };
  let receipt;
  try {
    const opening = createOpeningSession(first)!;
    assert.equal(opening.preview(answers).location, "图书馆");
    assert.throws(() => opening.confirm(answers, AbortSignal.abort()), /prepared_cancelled/);
    const wrong = first.prepareGroup({ id: "wrong-placement", steps: [
      { type: OPENING_PLACE, mode: "prepared", payload: { location: "教室" } },
      { type: OPENING_CONFIRM, mode: "prepared", payload: answers },
    ] });
    assert.equal(wrong.kind, "ready");
    assert.throws(() => first.executeGroup(wrong.ticket, [null, null]), /opening_location_mismatch/);
    assert.equal(opening.current(), null);
    assert.deepEqual(first.history(), []);
    receipt = opening.confirm(answers);
    assert.deepEqual(receipt.events.map(event => event.type), ["move.opening-placed", "opening.confirmed"]);
    first.execute({ id: "after-opening", type: "move.go", payload: { destination: "教室" } });
  } finally { await first.close(); }

  const reopened = await boot(openingCampus, file);
  try {
    const opening = createOpeningSession(reopened)!;
    assert.deepEqual(opening.confirm(answers), receipt);
    assert.throws(() => opening.confirm({ ...answers, class: "class-a" }), /command_id_conflict/);
    assert.deepEqual(opening.current(), { answers, location: "图书馆", date: "2025-04-08", time: "08:00:00" });
    assert.equal(reopened.service<LocationV1>(LOCATION_V1)!.current(), "教室");
    assert.equal(reopened.history().filter(event => event.type === "opening.confirmed").length, 1);
  } finally { await reopened.close(); }
});

test("opening: player world defers gameplay until confirmation; scene decisions get only their own grants", async () => {
  const typed = mockTypedDecision(() => { throw Error("explicit actions only"); });
  const observed = new Map<string, string>();
  const decision: PluginModule = {
    id: "opening-test-decision", version: "1.0.0", inject: [CONTEXT_V1], provides: [DECISION_V1],
    apply(ctx) {
      const context = ctx.get(CONTEXT_V1) as ContextV1;
      ctx.provide(DECISION_V1, {
        async decide(observation, actions) {
          const prompt = context.build(observation, actions).prompt;
          observed.set(observation.self.id, prompt);
          return { capability: actions[0].id, args: { text: prompt.includes("游星") ? "游星，欢迎报到。" : "你好，新同学。" } };
        },
      } satisfies DecisionV1);
    },
  };
  const authored = { ...agentCampus, plugins: agentCampus.plugins.map(entry =>
    entry.module.provides.includes(DECISION_V1) ? { module: decision, config: null } : entry) };
  const timed = activityClockWorld(groupSettledWorld(authored, {
    教室: { 图书馆: 30 }, 图书馆: { 教室: 40 },
  }));
  const profile = withWorldOpening(declaredActionWorld({ ...timed, plugins: [...timed.plugins, { module: typed, config: null }] }), campusOpeningConfig);
  const game = await openPlayerWorld(profile);
  try {
    assert.equal(game.startup.pending, true);
    assert.deepEqual(game.list(), []);
    await assert.rejects(game.catchUp(), /opening_required/);
    await assert.rejects(game.speak("你好", ["班长"]), /opening_required/);
    await assert.rejects(game.explicit({ id: "time.wait", args: { seconds: "1" } }), /opening_required/);
    assert.deepEqual(game.host.history(), []);
    const opening = game.opening!;
    await opening.confirm({ name: "游星", class: "class-a" });
    const result = await game.speak("大家好", ["班长", "同桌"]);
    assert.match(observed.get("班长")!, /游星/);
    assert.match(observed.get("班长")!, /二年 A 班/);
    assert.match(observed.get("同桌")!, /旁边的座位/);
    assert.doesNotMatch(observed.get("同桌")!, /游星|二年 A 班/);
    assert.ok(result.receipt.events.some(event => event.type === "talk.actor-spoke"));
    await game.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
    await game.explicit({ id: "time.continue", args: {} });
    assert.equal(game.host.service<LocationV1>(LOCATION_V1)!.current(), "图书馆");
  } finally { await game.close(); }
});
