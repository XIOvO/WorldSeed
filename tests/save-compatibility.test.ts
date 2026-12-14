import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { createSaveManager } from "../src/adapters/save-manager.ts";
import { upgradeStorySave } from "../src/adapters/story-save-upgrade.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { boot } from "../src/host/boot.ts";
import { storyFlags } from "../src/plugins/story-flags/index.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../src/sdk/services/story-rules.ts";
import { dayClock } from "../src/plugins/day-clock/index.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../src/sdk/services/day-clock.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import { DECISION_V1 } from "../src/sdk/services/turn.ts";
import { UNIFIED_STORY_V1, type UnifiedStoryV1 } from "../src/sdk/services/unified-story.ts";
import { lifecycleCommissionCampus } from "../src/worlds/commission-campus.ts";
import { campus, village } from "../src/worlds/profiles.ts";
import { withUnifiedStory } from "../src/worlds/story-world.ts";

const next = { ...campus, plugins: [...campus.plugins, { module: dayClock, config: null }] };
const move = { id: "walk", type: "move.go", payload: { destination: "图书馆" } };
type Game = Awaited<ReturnType<typeof boot>>;
const day = (g: Game) => g.service<DayClockV1>(DAY_CLOCK_V1)?.day();
const location = (g: Game) => g.service<LocationV1>(LOCATION_V1)!.current();

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "扩展 '$&[]-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function pathFor(dir: string, number: number) {
  const db = new DatabaseSync(join(dir, "catalog.sqlite"), { readOnly: true });
  try {
    const row = db.prepare("SELECT key FROM records WHERE number=?").get(number)!;
    return join(dir, String(row.key), "world.sqlite");
  } finally { db.close(); }
}

test("managed upgrade: add a real clock to two branches and a checkpoint, resume each version independently", async t => {
  const dir = folder(t);
  const m = createSaveManager(dir, campus, boot);
  const original = await m.newGame("原路线");
  const before = await m.save("出发前");
  const receipt = await m.use(g => g.execute(move));
  const other = await m.load(before.number);
  await m.use(g => g.execute({ id: "reply", type: "talk.say", payload: { character: "同桌", text: "明天见" } }));
  await m.close();
  const files = [original, before, other].map(r => pathFor(dir, r.number));
  const bytes = files.map(file => readFileSync(file));
  const upgraded = createSaveManager(dir, next, boot);
  const a = await upgraded.upgrade(original.number, campus, "additive", "图书馆新版本");
  try {
    assert.equal(upgraded.current(), undefined);
    assert.equal(upgraded.last(), other.number);
    await upgraded.resume(a.number);
    assert.equal(a.parent, original.number);
    assert.equal(a.saveId, original.saveId);
    assert.notEqual(a.branchId, original.branchId);
    assert.equal(await upgraded.use(location), "图书馆");
    assert.deepEqual(await upgraded.use(g => g.execute(move)), receipt);
    assert.equal(await upgraded.use(day), 1);
    await upgraded.use(g => g.execute({ id: "next", type: "clock.next-day", payload: null }));
    const b = await upgraded.upgrade(other.number, campus, "additive");
    assert.equal(upgraded.current()?.number, a.number);
    assert.equal(upgraded.last(), a.number);
    await upgraded.resume(b.number);
    assert.equal(b.parent, other.number);
    assert.notEqual(b.branchId, a.branchId);
    assert.equal(await upgraded.use(location), "教室");
    assert.equal(await upgraded.use(day), 1);
    assert.deepEqual(await upgraded.use(g => g.history().map(e => e.type)), ["talk.spoke"]);
    const c = await upgraded.upgrade(before.number, campus, "additive");
    await upgraded.resume(c.number);
    assert.equal(c.parent, before.number);
    assert.deepEqual(await upgraded.use(g => g.history()), []);
    await upgraded.resume(a.number);
    assert.equal(await upgraded.use(day), 2);
  } finally { await upgraded.close(); }
  assert.deepEqual(files.map(file => readFileSync(file)), bytes);
  const reopened = createSaveManager(dir, next, boot);
  try {
    assert.deepEqual(await reopened.resume(), a);
    assert.equal(await reopened.use(day), 2);
    assert.equal(await reopened.use(location), "图书馆");
  } finally { await reopened.close(); }
  const old = createSaveManager(dir, campus, boot);
  try {
    await old.resume(original.number);
    assert.equal(await old.use(day), undefined);
    assert.equal(await old.use(location), "图书馆");
    assert.deepEqual(await old.use(g => g.execute(move)), receipt);
    await old.load(before.number);
    assert.equal(await old.use(location), "教室");
  } finally { await old.close(); }
});

test("managed upgrade: unexpected config, active source, wrong profile and damaged checkpoint cannot replace progress", async t => {
  const dir = folder(t), old = createSaveManager(dir, campus, boot);
  const original = await old.newGame("A");
  const cp = await old.save("A");
  await old.close();
  const changed = { ...next, plugins: next.plugins.map((p, i) => i ? p : { ...p, config: null }) };
  const wrong = createSaveManager(dir, changed, boot);
  try {
    await assert.rejects(wrong.upgrade(original.number, campus, "additive"), /save_upgrade_not_additive/);
    assert.equal(wrong.last(), original.number);
  } finally { await wrong.close(); }
  const m = createSaveManager(dir, next, boot);
  try {
    const active = await m.newGame("B");
    const files = readdirSync(dir).sort();
    await assert.rejects(m.upgrade(active.number, next, "additive"), /save_upgrade_source_active/);
    await assert.rejects(m.upgrade(original.number, village, "additive"), /save_upgrade_source_mismatch/);
    writeFileSync(pathFor(dir, cp.number), "broken");
    await assert.rejects(m.upgrade(cp.number, campus, "additive"), /save_snapshot_changed/);
    assert.equal(m.current()?.number, active.number);
    assert.equal(m.last(), active.number);
    assert.equal(m.list().length, 3);
    assert.deepEqual(readdirSync(dir).sort(), files);
    assert.equal(await m.use(day), 1);
  } finally { await m.close(); }
});

test("managed upgrade: a catalog failure discards the verified copy and preserves both sessions", async t => {
  const dir = folder(t), old = createSaveManager(dir, campus, boot);
  const original = await old.newGame("A");
  await old.close();
  const m = createSaveManager(dir, next, boot);
  try {
    const active = await m.newGame("B");
    const db = new DatabaseSync(join(dir, "catalog.sqlite"));
    try { db.exec("CREATE TRIGGER fail BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT,'fixture_full'); END"); }
    finally { db.close(); }
    const files = readdirSync(dir).sort(), bytes = readFileSync(pathFor(dir, original.number));
    await assert.rejects(m.upgrade(original.number, campus, "additive"), /fixture_full/);
    assert.deepEqual(readdirSync(dir).sort(), files);
    assert.deepEqual(readFileSync(pathFor(dir, original.number)), bytes);
    assert.equal(m.last(), active.number);
    assert.equal(await m.use(day), 1);
  } finally { await m.close(); }
});

test("managed upgrade: legacy Story and Lifecycle use the explicit converter, keeping history and refusing stray journals", async t => {
  const dir = folder(t);
  let calls = 0;
  const source = lifecycleCommissionCampus({
    module: { id: "offline-decision", version: "1", inject: [], provides: [DECISION_V1],
      apply(ctx) { ctx.provide(DECISION_V1, { decide: async () => { calls++; throw Error("offline"); } }); } },
    config: null,
  }, { module: mockTypedDecision(() => { throw Error("explicit_only"); }), config: null });
  const old = createSaveManager(dir, source, openPlayerWorld);
  const original = await old.newGame("旧剧情");
  await old.use(async g => {
    await g.opening!.confirm({ name: "新生", class: "class-b" });
    await g.explicit({ id: "time.wait", args: { seconds: "4200" } });
  });
  const history = await old.use(g => g.host.history());
  assert.ok(history.some(e => e.type === "story-life.offer-ready"));
  await old.close();
  const file = pathFor(dir, original.number), bytes = readFileSync(file);
  const dest = join(dir, "unified.sqlite");
  writeFileSync(dest + "-wal", "keep");
  await assert.rejects(upgradeStorySave(file, dest, source), /story_upgrade_output_exists/);
  assert.equal(readFileSync(dest + "-wal", "utf8"), "keep");
  const wrong = createSaveManager(dir, next, boot);
  try {
    await assert.rejects(wrong.upgrade(original.number, source, "unified-story"), /save_upgrade_target_mismatch/);
  } finally { await wrong.close(); }
  const callsBeforeUpgrade = calls;
  const m = createSaveManager(dir, withUnifiedStory(source), openPlayerWorld);
  try {
    await assert.rejects(m.upgrade(original.number, source, "additive"), /save_upgrade_not_additive/);
    const upgraded = await m.upgrade(original.number, source, "unified-story");
    assert.equal(upgraded.parent, original.number);
    assert.equal(m.current(), undefined);
    assert.equal(m.last(), original.number);
    assert.equal(calls, callsBeforeUpgrade);
    const probe = await boot(withUnifiedStory(source), pathFor(dir, upgraded.number));
    try { assert.deepEqual(probe.history(), history); }
    finally { await probe.close(); }
    await m.resume(upgraded.number);
    assert.equal(calls, callsBeforeUpgrade + 1);
    const after = await m.use(g => g.host.history());
    assert.deepEqual(after.slice(0, history.length), history);
    assert.deepEqual(after.slice(history.length).map(e => e.type), ["gm.deferred"]);
    assert.equal(await m.use(g => g.host.service<UnifiedStoryV1>(UNIFIED_STORY_V1)!
      .status("reading-list-request").progress?.offered), true);
    assert.deepEqual(readFileSync(file), bytes);
  } finally { await m.close(); }
});

test("managed upgrade: two releases add clock then flags without resetting time, rollback keeps the intermediate branch", async t => {
  const dir = folder(t);
  const old = createSaveManager(dir, campus, boot);
  const first = await old.newGame("第一版");
  await old.use(game => game.execute(move));
  await old.close();

  const middle = createSaveManager(dir, next, boot);
  const second = await middle.upgrade(first.number, campus, "additive");
  try {
    await middle.resume(second.number);
    await middle.use(g => g.execute({ id: "day2", type: "clock.next-day", payload: null }));
  } finally { await middle.close(); }

  const latest = { ...next, plugins: [...next.plugins, { module: storyFlags, config: {
    definitions: [{ id: "joined", kind: "boolean", initial: false }], bindings: [],
  } }] };
  const current = createSaveManager(dir, latest, boot);
  try {
    const third = await current.upgrade(second.number, next, "additive");
    assert.equal(third.parent, second.number);
    assert.equal(third.saveId, first.saveId);
    assert.equal(new Set([first.branchId, second.branchId, third.branchId]).size, 3);
    await current.resume(third.number);
    assert.equal(await current.use(location), "图书馆");
    assert.equal(await current.use(day), 2);
    assert.equal(await current.use(g => g.service<StoryFlagsV1>(STORY_FLAGS_V1)!.definition("joined")?.initial), false);
    await current.use(g => g.execute({ id: "day3", type: "clock.next-day", payload: null }));
    assert.equal(await current.use(day), 3);
  } finally { await current.close(); }

  const rollback = createSaveManager(dir, next, boot);
  try {
    await assert.rejects(rollback.upgrade(rollback.last()!, latest, "additive"), /save_upgrade_not_additive/);
    await rollback.resume(second.number);
    assert.equal(await rollback.use(day), 2);
    assert.equal(await rollback.use(g => g.service(STORY_FLAGS_V1)), undefined);
  } finally { await rollback.close(); }
});
