import { createSaveManager } from "../src/adapters/save-manager.ts";
import { encodeState, decodeState } from "../src/kernel/kernel.ts";
import { boot } from "../src/host/boot.ts";
import { cifStore } from "../src/adapters/cif-store.ts";
import { upgradeCifSave } from "../src/adapters/cif-store-upgrade.ts";
import { upgradeAdditiveSave } from "../src/adapters/save-upgrade.ts";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { publishCifCatalog, withCifCatalog } from "../src/adapters/cif-catalog.ts";
import { withCharacterState } from "../src/worlds/character-state.ts";
import { CHARACTER_REPLY_V1, type CharacterReplyV1 } from "../src/sdk/services/character-state.ts";
import { inspectCifRuntime } from "../src/adapters/cif-runtime.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { cif04Campus } from "../src/worlds/cif04-campus.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import type { Actor } from "../src/plugins/character-cif/index.ts";
import type { Cif04Profile } from "../src/plugins/character-cif/profile04.ts";
import { object, type WorldProfile } from "../src/sdk/index.ts";
import { DAILY_GENERATOR_V3, COGNITION_REVIEW_V4, IDENTITY_AUDIT_V3,
  COGNITION_CHECK_V4, type EventCognitionCheck, type EventDailyGenerator, type EventCognitionReview, type EventIdentityAuditor } from "../src/sdk/services/event-consumers.ts";
import { DECISION_V1 } from "../src/sdk/services/turn.ts";

function provider(id: string, key: string, service: object): WorldProfile["plugins"][number] {
  return { module: { id, version: "1", inject: [], provides: [key], apply(ctx) { ctx.provide(key, service); } }, config: null };
}
const generator = provider("activation-memory-fixture", DAILY_GENERATOR_V3, {
  fits: () => true,
  async generate(brief) {
    return { summary: brief.evidence.length ? "校园交谈" : "", entries: brief.evidence.map(item => ({
      content: "和新同学交谈。", importance: 0.8, emotions: [], cues: [], evidenceIds: [item.id],
    })) };
  },
} satisfies EventDailyGenerator);
const reviewer = provider("activation-review-fixture", COGNITION_REVIEW_V4, {
  async assess(brief) {
    const evidence = brief.actorId === "同桌" ? brief.evidence.filter(item => item.sourceType === "talk.spoke") : [];
    const impacts = evidence.length >= 2 ? ["rapport", "reliability"].map((groupId, index) => ({
      targetId: "social-player", groupId, evidenceId: evidence[index].id, direction: "oppose" as const,
      diagnosticity: 1, credibility: 1, novelty: 1, reason: "两次独立互动。",
    })) : [];
    return { l2: { impacts, knowledge: [] }, identityImpacts: [] };
  },
  async revise(eligible) { return eligible.map(item => ({ targetId: item.target.id, text: "我发现这位同学愿意主动帮忙。" })); },
  async proposeIdentityBatch() { return []; },
} satisfies EventCognitionReview);
const auditor = provider("activation-audit-fixture", IDENTITY_AUDIT_V3, {
  async auditBatch() { throw Error("unexpected_identity_audit"); },
} satisfies EventIdentityAuditor);

function campus(decision = provider("decision", DECISION_V1, {
  async decide() { return { capability: "dialogue.speak.v1", args: { text: "你好。" } }; },
})) {
  const world = cif04Campus(decision, { module: mockTypedDecision(() => { throw Error("explicit_only"); }), config: null },
    generator, reviewer, auditor);
  return { ...world, plugins: world.plugins.map(p => ({ ...p, config: structuredClone(p.config) })) };
}
function settings(world: WorldProfile) {
  return object(world.plugins.find(p => p.module.id === "character-cif")!.config) as { actors: Actor[]; cif04: Cif04Profile[] };
}
function catalog(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "ws-cif-catalog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "campus.cif.sqlite");
}

test("relational CIF catalog preserves ordering, social facets, evidence and all other profile settings", t => {
  const file = catalog(t), world = campus();
  const { actors, cif04 } = settings(world);
  const a = actors.find(a => a.actorId === "同桌")!;
  a.sources.push({ id: "another", kind: "prior-setting" });
  a.entries.push({ id: "uncertain", version: 2, kind: "epistemic", status: "contested", confidence: 0.25,
    text: "借阅时间可能有变。", sourceIds: [a.sources[0].id], opposingSourceIds: ["another"] });
  cif04[0].social.reverse();
  const pin = publishCifCatalog(file, world, 1);
  assert.deepEqual(publishCifCatalog(file, world, 1), pin);
  assert.deepEqual(settings(withCifCatalog(campus(), file, pin)), settings(world));
  const db = new DatabaseSync(file);
  try {
    const row = db.prepare("SELECT * FROM cif_social WHERE world_id=? AND version=? AND observer=? AND target_id=?")
      .get(world.id, 1, "同桌", "班长")!;
    assert.equal(row.facet, "interpretation");
    assert.match(String(row.content), /看重约定/);
    assert.equal(db.prepare("SELECT source_id FROM cif_item_source WHERE role='oppose'").get()!.source_id, "another");
    db.exec("PRAGMA foreign_keys=ON");
    assert.throws(() => db.exec("UPDATE cif_item_source SET source_id='another' WHERE actor_key IN (SELECT actor_key FROM cif_actor WHERE actor_id='班长')"), /FOREIGN KEY/);
  } finally { db.close(); }
});

test("unapproved notes, foreign sources, unrelated databases and wrong pins are rejected", t => {
  const file = catalog(t), world = campus(), bad = campus();
  settings(bad).cif04[0].references[0].use = "latent";
  assert.throws(() => publishCifCatalog(file, bad, 1), /cif04_profile_invalid/);
  const roster = settings(bad).actors;
  roster[1].sources.push({ id: "other", kind: "prior-setting" });
  roster[0].entries[0].sourceIds = ["other"];
  assert.throws(() => publishCifCatalog(file, bad, 1), /cif_baseline_invalid/);
  const foreign = file + ".other.cif.sqlite", db = new DatabaseSync(foreign);
  try { db.exec("CREATE TABLE state(value TEXT)"); } finally { db.close(); }
  const before = readFileSync(foreign);
  assert.throws(() => publishCifCatalog(foreign, world, 1), /catalog_incompatible/);
  assert.deepEqual(readFileSync(foreign), before);
  const pin = publishCifCatalog(file, world, 1);
  assert.throws(() => withCifCatalog(world, file, { ...pin, version: 2 }), /pin_mismatch/);
  assert.throws(() => withCifCatalog(world, file, { ...pin, digest: "wrong" }), /pin_mismatch/);
  assert.throws(() => withCifCatalog({ ...world, id: "elsewhere" }, file, pin), /world_mismatch/);
  settings(world).actors.reverse();
  assert.throws(() => withCifCatalog(world, file, pin), /roster_mismatch/);
});

test("a failed publication rolls back all rows and modified content fails verification", t => {
  const file = catalog(t), world = campus(), pin = publishCifCatalog(file, world, 1);
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TRIGGER stop BEFORE INSERT ON cif_cue BEGIN SELECT RAISE(ABORT,'stop_import'); END");
    assert.throws(() => publishCifCatalog(file, world, 2), /stop_import/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cif_release").get()!.n, 1);
    assert.deepEqual(settings(withCifCatalog(world, file, pin)), settings(world));
    db.exec("UPDATE cif_item SET content='改动' WHERE item_id='voice'");
    assert.throws(() => withCifCatalog(world, file, pin), /digest_mismatch/);
  } finally { db.close(); }
});

test("two saves can share one baseline, resume without reactivation and reject a revised composition", async t => {
  const file = catalog(t), world = campus();
  const v1 = publishCifCatalog(file, world, 1), revision = campus();
  settings(revision).cif04[0].references[0].text = "最近喜欢阅读诗集。";
  assert.throws(() => publishCifCatalog(file, revision, 1), /version_conflict/);
  const v2 = publishCifCatalog(file, revision, 2);
  const before = readFileSync(file);
  const template = campus();
  Reflect.deleteProperty(settings(template), "cif04");
  const mounted = withCifCatalog(template, file, v1), changed = withCifCatalog(template, file, v2);
  assert.equal(settings(template).cif04, undefined);
  assert.deepEqual(settings(changed), settings(revision));
  for (const relationship of ["old-friend", "new-student"]) {
    const path = file + "." + relationship + ".sqlite";
    const old = relationship === "old-friend";
    if (old) await (await boot(world, path)).close(); // existing JSON-only save
    const game = await openPlayerWorld(old ? world : mounted, path);
    try {
      await game.opening!.confirm({ name: "甲", relationship, "private-note": "班长备注" });
      await game.speak("你好", ["同桌"]);
    } finally { await game.close(); }
    const saved = readFileSync(path);
    await assert.rejects(openPlayerWorld(changed, path), /composition_incompatible/);
    assert.deepEqual(readFileSync(path), saved);
    const reopened = await openPlayerWorld(mounted, path);
    try {
      assert.equal(await reopened.activateCharacter!("同桌"), false);
      const view = reopened.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.read("同桌");
      assert.match(view.find(e => e.id === "social-player")!.text, old ? /以前认识/ : /第一次见到/);
    } finally { await reopened.close(); }
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT value FROM meta WHERE key='storage'").get()?.value, old ? undefined : cifStore.id);
      if (old) assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name LIKE 'cif_%'").get(), undefined);
      const row = db.prepare(old ? `SELECT json_extract(e.value,'$.text') AS content
        FROM state s, json_each(s.value,'$.actors') a, json_each(a.value,'$.entries') e
        WHERE s.namespace='cognition' AND json_extract(a.value,'$.actorId')=?
        AND json_extract(e.value,'$.id')='social-player'` :
        "SELECT content FROM cif_current WHERE actor_id=? AND item_id='social-player'").get("同桌")!;
      assert.match(String(row.content), old ? /以前认识/ : /第一次见到/);
    } finally { db.close(); }
  }
  assert.deepEqual(readFileSync(file), before);
});

function openingSet() {
  const early = campus(), later = campus();
  const classmate = settings(later).actors.find(a => a.actorId === "同桌")!;
  classmate.entries.find(e => e.id === "belief-friendship")!.text = "过去的合作让我更加相信相互支持的价值。";
  settings(later).cif04[0].references[0].text = "喜欢给新同学推荐旧书。";
  function opening(id: string, startAt: string) {
    return { id, startAt, profiles: settings(early).actors.map(a => ({
      actorId: a.actorId, stageId: a.actorId === "同桌" ? id : "common", revision: 1,
    })) };
  }
  return { early, later, first: opening("arrival", "2025-04-08T08:00:00"),
    next: opening("after-meeting", "2025-04-09T08:00:00") };
}

test("scenarios pin independent character revisions, reuse other actors and reject conflicts", t => {
  const file = catalog(t), { early, later, first, next } = openingSet();
  const p1 = publishCifCatalog(file, early, 1, first), p2 = publishCifCatalog(file, later, 1, next);
  assert.deepEqual(publishCifCatalog(file, later, 1, next), p2);
  assert.deepEqual(settings(withCifCatalog(early, file, p2)), settings(later));
  assert.deepEqual(settings(withCifCatalog(later, file, p1)), settings(early));
  assert.throws(() => publishCifCatalog(file, later, 2, first), /profile_revision_conflict/);
  assert.throws(() => publishCifCatalog(file, later, 2, { ...next, profiles: next.profiles.slice(1) }), /scenario_invalid/);
  assert.throws(() => publishCifCatalog(file, early, 1, { ...first, startAt: "2025-02-30T10:00:00" }), /story_time_invalid/);
  assert.throws(() => withCifCatalog(early, file, { ...p1, scenarioId: next.id }), /pin_mismatch/);
  const db = new DatabaseSync(file);
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM cif_actor").get()!.n, settings(early).actors.length + 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM cif_release").get()!.n, 2);
    const old = settings(later).cif04[0].references[0].text;
    settings(later).cif04[0].references[0].text = "修订后的偏好。";
    next.profiles.find(p => p.actorId === "同桌")!.revision++;
    const p3 = publishCifCatalog(file, later, 2, next);
    assert.deepEqual(settings(withCifCatalog(early, file, p3)), settings(later));
    assert.equal(settings(withCifCatalog(early, file, p2)).cif04[0].references[0].text, old);
    db.exec("UPDATE cif_release SET start_at='2025-05-01T08:00:00' WHERE scenario_id='arrival'");
    assert.throws(() => withCifCatalog(early, file, p1), /digest_mismatch/);
  } finally { db.close(); }
});

test("the first timeline reaches the second start date without switching CIF, retaining day-one evidence", async t => {
  const file = catalog(t), { early, later, first, next } = openingSet();
  const p1 = publishCifCatalog(file, early, 1, first), p2 = publishCifCatalog(file, later, 1, next);
  const firstWorld = withCifCatalog(early, file, p1), second = withCifCatalog(early, file, p2);
  const before = readFileSync(file);
  const path = file + ".early.sqlite";
  for (const world of [firstWorld, second]) {
    const initial = world === firstWorld;
    const game = await openPlayerWorld(world, initial ? path : file + ".later.sqlite");
    try {
      const clock = game.host.service<WorldClockV1>(WORLD_CLOCK_V1)!;
      assert.equal(clock.view().date, initial ? "2025-04-08" : "2025-04-09");
      await game.opening!.confirm({ name: "甲", relationship: "old-friend", "private-note": "班长备注" });
      await game.speak("你好", ["同桌"]);
      const view = game.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!;
      const belief = () => view.read("同桌").find(e => e.id === "belief-friendship")!.text;
      assert.match(belief(), initial ? /共同完成/ : /过去的合作/);
      if (initial) {
        await game.speak("帮你整理一下书桌吧", ["同桌"]);
        const wait = 86400 + 8 * 3600 - clock.view().second;
        await game.explicit({ id: "time.wait", args: { seconds: String(wait) } });
        assert.equal(clock.view().date, "2025-04-09");
        assert.match(belief(), /共同完成/);
      }
    } finally { await game.close(); }
  }
  const saved = readFileSync(path);
  await assert.rejects(openPlayerWorld(second, path), /composition_incompatible/);
  const db = inspectCifRuntime(path);
  try {
    const versions = db.prepare("SELECT * FROM cif_revision WHERE actor_id=? AND item_id=? ORDER BY version")
      .all("同桌", "social-player");
    assert.equal(versions.length, 2);
    assert.match(String(versions[0].content), /以前认识/);
    assert.equal(versions[0].retired_day, 1);
    assert.equal(versions[1].retired_day, null);
    assert.equal(db.prepare("SELECT version FROM cif_current WHERE actor_id=? AND target_id=?").get("同桌","player")!.version, 2);
    const chain = db.prepare(`SELECT i.version, i.direction, e.event_type, m.content
      FROM cif_impact i JOIN cif_evidence e USING(evidence_id)
      JOIN cif_memory_source s USING(actor_id,evidence_id)
      JOIN cif_memory m USING(actor_id,memory_id)
      WHERE i.actor_id=? AND i.item_id=? AND i.effective>0`).all("同桌","social-player");
    assert.equal(chain.length, 2);
    assert.ok(chain.every(r => r.version === 1 && r.event_type === "talk.spoke" && r.direction === "oppose"));
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
    assert.throws(() => db.exec("DELETE FROM cif_revision"), /readonly/);
  } finally { db.close(); }
  assert.deepEqual(readFileSync(path), saved);
  const reopened = await openPlayerWorld(withCifCatalog(later, file, p1), path);
  try {
    assert.equal(await reopened.activateCharacter!("同桌"), false);
    const view = reopened.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.read("同桌");
    assert.match(view.find(e => e.id === "social-player")!.text, /主动帮忙/);
  } finally { await reopened.close(); }
  assert.deepEqual(readFileSync(file), before);
  const altered = new DatabaseSync(path);
  try {
    altered.exec("UPDATE meta SET value='future' WHERE key='storage'");
    assert.throws(() => inspectCifRuntime(path), /incompatible/);
    await assert.rejects(openPlayerWorld(firstWorld, path), /storage_incompatible/);
    altered.prepare("UPDATE meta SET value=? WHERE key='storage'").run(cifStore.id);
    altered.exec("PRAGMA foreign_keys=OFF; DELETE FROM cif_observation WHERE actor_id='同桌'");
    assert.throws(() => inspectCifRuntime(path), /FOREIGN KEY/);
    await assert.rejects(openPlayerWorld(firstWorld, path), /storage_foreign_key_failed/);
  } finally { altered.close(); }
});

test("optional actor state is projected only while active in game time", async t => {
  const file = catalog(t), path = file + ".state.sqlite";
  const { early, first } = openingSet();
  const pin = publishCifCatalog(file, early, 1, first);
  const choice = { capability: "dialogue.speak.v1", args: { text: "你好。" } };
  const base = campus({ module: { id: "joint", version: "1", inject: [], provides: [DECISION_V1, CHARACTER_REPLY_V1],
    apply(ctx) {
      ctx.provide(DECISION_V1, { async decide() { return choice; } });
      ctx.provide(CHARACTER_REPLY_V1, { async reply() {
        return { choice, changes: { emotion: { text: "有点紧张", ttlSeconds: 30 },
          plan: { text: "整理书签", phase: "paused" } } };
      } } satisfies CharacterReplyV1);
    } }, config: null });
  const world = withCharacterState(withCifCatalog(base, file, pin));
  for (const initial of [true, false]) {
    const game = await openPlayerWorld(world, path);
    try {
      if (initial) {
        await game.opening!.confirm({ name: "甲", relationship: "new-student", "private-note": "备注" });
        await game.speak("你好", ["同桌"]);
      } else await game.explicit({ id: "time.wait", args: { seconds: "30" } });
    } finally { await game.close(); }
    const db = inspectCifRuntime(path);
    try {
      const fields = db.prepare("SELECT * FROM cif_condition WHERE actor_id=? ORDER BY field").all("同桌");
      assert.deepEqual(fields.map(r => r.field), initial ? ["emotion", "plan"] : ["plan"]);
      assert.equal(fields.at(-1)!.phase, "paused");
    } finally { db.close(); }
  }
});

test("v1 whole-release rows still load read-only and publication never upgrades them in place", t => {
  const file = catalog(t), world = campus(), pin = publishCifCatalog(file, world, 1);
  const db = new DatabaseSync(file);
  try {
    // Recreate the old table layout while retaining all existing item and source rows.
    db.exec(`PRAGMA foreign_keys=OFF;
      DROP VIEW cif_scenario_profiles;
      DROP VIEW cif_social;
      CREATE TABLE old_actor(actor_key INTEGER PRIMARY KEY, release_id INTEGER NOT NULL,
        actor_id TEXT NOT NULL, position INTEGER NOT NULL, profile_position INTEGER) STRICT;
      INSERT INTO old_actor SELECT actor_key,release_id,actor_id,position,profile_position FROM cif_release_actor;
      DROP TABLE cif_release_actor;
      DROP TABLE cif_actor;
      ALTER TABLE old_actor RENAME TO cif_actor;
      CREATE TABLE old_release AS SELECT release_id,world_id,version,digest FROM cif_release;
      DROP TABLE cif_release;
      ALTER TABLE old_release RENAME TO cif_release;
      PRAGMA user_version=1;`);
  } finally { db.close(); }
  const before = readFileSync(file);
  assert.deepEqual(settings(withCifCatalog(world, file, pin)), settings(world));
  assert.throws(() => publishCifCatalog(file, world, 2), /catalog_incompatible/);
  assert.deepEqual(readFileSync(file), before);
});

test("upgrade a closed old save into a separate relational copy, preserve history and support module additions", async t => {
  const file = catalog(t), path = file + ".legacy", copy = file + ".rows";
  const world = campus();
  await (await boot(world, path)).close();
  const game = await openPlayerWorld(world, path);
  try {
    await game.opening!.confirm({ name: "甲", relationship: "old-friend", "private-note": "备注" });
    await game.speak("你好", ["同桌"]);
    await game.speak("一起整理吧", ["同桌"]);
    await game.explicit({ id: "time.wait", args: { seconds: "57600" } });
  } finally { await game.close(); }
  const before = readFileSync(path);
  await assert.rejects(upgradeCifSave(path, copy, { ...world, id: "wrong" }), /mismatch/);
  await upgradeCifSave(path, copy, world);
  assert.deepEqual(readFileSync(path), before);
  await assert.rejects(upgradeCifSave(path, copy, world), /destination_exists/);
  const source = new DatabaseSync(path, { readOnly: true });
  const db = new DatabaseSync(copy);
  try {
    for (const query of ["SELECT * FROM events ORDER BY sequence", "SELECT * FROM receipts ORDER BY id"])
      assert.deepEqual(db.prepare(query).all(), source.prepare(query).all());
    assert.equal(db.prepare("SELECT count(*) n FROM cif_revision WHERE retired_day IS NOT NULL").get()!.n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM cif_impact").get()!.n, 2);
    assert.ok(db.prepare("SELECT 1 FROM cif_memory_source").get());
    assert.equal(db.prepare("SELECT json_type(value,'$.header.records') t FROM state WHERE namespace='evidence'").get()!.t, null);
  } finally { source.close(); db.close(); }
  const extra = provider("extra", "world.optional.v1", {});
  const target = { ...world, id: world.id + "-extra", plugins: [...world.plugins, extra] };
  await upgradeAdditiveSave(copy, file + ".extended", world, target);
  const resumed = await openPlayerWorld(target, file + ".extended");
  try {
    const view = resumed.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.read("同桌");
    assert.match(view.find(e => e.id === "social-player")!.text, /主动帮忙/);
    await resumed.speak("继续吧", ["同桌"]);
  } finally { await resumed.close(); }
  assert.deepEqual(readFileSync(path), before);
});

test("a receipt failure rolls activation, event, header and row writes back together", async t => {
  const path = catalog(t) + ".atomic", world = campus();
  const game = await openPlayerWorld(world, path);
  const db = new DatabaseSync(path);
  try {
    await game.opening!.confirm({ name: "甲", relationship: "new-student", "private-note": "备注" });
    const snapshot = () => ["state","events","receipts","cif_cognition","cif_revision"].map(table =>
      db.prepare("SELECT * FROM " + table).all());
    const initial = snapshot();
    db.exec(`CREATE TRIGGER fail_after_rows BEFORE INSERT ON receipts
      WHEN EXISTS(SELECT 1 FROM cif_cognition WHERE actor_id='同桌')
      BEGIN SELECT RAISE(ABORT,'abort_receipt'); END`);
    await assert.rejects(game.activateCharacter!("同桌"), /abort_receipt/);
    assert.deepEqual(snapshot(), initial);
    db.exec("DROP TRIGGER fail_after_rows");
    assert.equal(await game.activateCharacter!("同桌"), true);
    assert.ok(db.prepare("SELECT 1 FROM cif_current WHERE actor_id='同桌'").get());
  } finally { db.close(); await game.close(); }
  await assert.rejects(boot(world, path), /storage_incompatible/);
  const tamper = new DatabaseSync(path);
  try { tamper.exec("UPDATE cif_revision SET content='wrong' WHERE actor_id='同桌'"); }
  finally { tamper.close(); }
  await assert.rejects(openPlayerWorld(world, path), /storage_integrity_failed/);
});

test("managed conversion forks a playable branch without overwriting a checkpoint", async t => {
  const root = catalog(t) + ".manager", world = campus();
  const make = createSaveManager(root, world, async (profile, file) => {
    await (await boot(profile, file)).close();
    return openPlayerWorld(profile, file);
  });
  const snapshot = await (async () => {
    try {
      await make.newGame("legacy");
      await make.use(async g => {
        await g.opening!.confirm({ name: "甲", relationship: "old-friend", "private-note": "备注" });
        await g.speak("你好", ["同桌"]);
      });
      return await make.save("手动存档");
    } finally { await make.close(); }
  })();
  const manager = createSaveManager(root, world, openPlayerWorld);
  try {
    const upgraded = await manager.upgrade(snapshot.number, world, "cif-rows");
    assert.equal(upgraded.parent, snapshot.number);
    assert.equal(upgraded.initialRevision, snapshot.initialRevision);
    await manager.resume(upgraded.number);
    await manager.use(g => g.speak("继续", ["同桌"]));
    const legacy = await manager.load(snapshot.number);
    assert.equal(legacy.initialRevision, snapshot.initialRevision);
    await manager.use(g => g.speak("另一条路", ["同桌"]));
  } finally { await manager.close(); }
});

test("long diary writes only the new day and its evidence links", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(cifStore.schema);
    db.exec("BEGIN");
    const ev = db.prepare("INSERT INTO cif_evidence VALUES(?,?,?,NULL,NULL,'{}')");
    const seen = db.prepare("INSERT INTO cif_observation VALUES('actor',?,0)");
    const day = (n: number) => {
      ev.run(String(n), n, "talk.spoke");
      seen.run(String(n));
      return { actorId: "actor", day: n, summary: "a".repeat(200),
        entries: Array.from({ length: 4 }, (_, i) => ({ id: n + "-" + i, importance: 0.6, emotions: [],
          content: "a".repeat(180), cues: [], evidenceIds: [String(n)] })) };
    };
    const days = Array.from({ length: 1000 }, (_, i) => day(i + 1));
    const state = (list: typeof days) => ({ actors: [{ id: "actor", next: list.length + 1, after: list.length, days: list }] });
    const codec = cifStore.codecs.get("daily-memory")!;
    const previous = state(days);
    encodeState(db, codec, undefined, previous);
    const next = state([...days, day(1001)]);
    const changes = () => Number(db.prepare("SELECT total_changes() n").get()!.n);
    const before = changes();
    const value = encodeState(db, codec, previous, next);
    assert.equal(changes() - before, 9);
    assert.ok(Buffer.byteLength(value) < 256);
    assert.deepEqual(decodeState(db, codec, value), next);
    db.exec("ROLLBACK");
  } finally { db.close(); }
});
