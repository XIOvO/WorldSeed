import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { previewAdditiveSaveUpgrade } from "../src/adapters/save-upgrade-preview.ts";
import { upgradeAdditiveSave } from "../src/adapters/save-upgrade.ts";
import { boot } from "../src/host/boot.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, string, type PluginModule } from "../src/sdk/index.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";

test("additive save preflight validates a real closed save and leaves it byte-identical", async t => {
  const dir = mkdtempSync(join(tmpdir(), "save-upgrade-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "old.sqlite");
  const source = agentCampus;
  const addon: PluginModule = { id: "optional-notebook", version: "1.0.0", inject: [DOMAIN_REGISTRY], provides: [], apply(ctx) {
    const domain = domainRegistry(ctx).register({ namespace: "notebook", initial: { entries: [] }, commands: {}, reducers: {} });
    ctx.effect(() => domain.dispose);
  } };
  const target = { id: "agent-campus-notebook", plugins: [...source.plugins, { module: addon, config: null }] };
  const game = await boot(source, path);
  try { game.execute({ id: "old-dialogue", type: "talk.say", payload: { character: "同桌", text: "记住这一天" } }); }
  finally { await game.close(); }
  const before = readFileSync(path);
  const result = await previewAdditiveSaveUpgrade(path, source, target);
  assert.deepEqual(result.addedPlugins, ["optional-notebook"]);
  assert.ok(result.namespaces.includes("talk"));
  assert.equal(result.events, 1);
  assert.equal(result.receipts, 1);
  assert.equal(result.writableMigration, false);
  await assert.rejects(previewAdditiveSaveUpgrade(path, { ...source, id: "wrong" }, target), /save_upgrade_source_mismatch/);
  const changed = { ...target, plugins: [{ ...source.plugins[0], config: null }, ...target.plugins.slice(1)] };
  await assert.rejects(previewAdditiveSaveUpgrade(path, source, changed), /save_upgrade_not_additive/);
  await assert.rejects(boot(target, path), /composition_incompatible/);
  assert.deepEqual(readFileSync(path), before);
});

const NOTEBOOK = "world.upgrade-test-notebook.v1";
const notebook: PluginModule = {
  id: "upgrade-test-notebook", version: "1.0.0", inject: [DOMAIN_REGISTRY], provides: [NOTEBOOK],
  apply(ctx) {
    const domain = domainRegistry(ctx).register({
      namespace: "notebook", initial: { entries: ["初始说明"] },
      commands: { "notebook.record": (_state, payload) => [{ type: "notebook.recorded", payload: string(payload) }] },
      reducers: { "notebook.recorded": (state, payload) => ({ entries: [...(object(state).entries as string[]), string(payload)] }) },
    });
    ctx.effect(() => domain.dispose);
    ctx.provide(NOTEBOOK, { entries: () => object(domain.read()).entries });
  },
};
const target = { id: "agent-campus-upgraded", plugins: [...agentCampus.plugins, { module: notebook, config: null }] };
const oldDialogue = { id: "original-turn", type: "talk.say", payload: { character: "同桌", text: "旧档中的一句话" } };

async function sourceFile(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "worldseed-offline-upgrade-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const sourcePath = join(folder, "source.sqlite"), path = join(folder, "upgraded.sqlite");
  const host = await boot(agentCampus, sourcePath);
  try { return { folder, sourcePath, path, receipt: host.execute(oldDialogue) }; }
  finally { await host.close(); }
}

function stateAndLog(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      state: db.prepare("SELECT * FROM state ORDER BY namespace").all(),
      events: db.prepare("SELECT * FROM events ORDER BY sequence").all(),
      receipts: db.prepare("SELECT * FROM receipts ORDER BY id").all(),
    };
  } finally { db.close(); }
}

test("offline additive upgrade keeps original rows and receipts, and the new plugin can be used after reopen", async t => {
  const { folder, sourcePath, path, receipt } = await sourceFile(t);
  const rows = stateAndLog(sourcePath), bytes = readFileSync(sourcePath);
  const result = await upgradeAdditiveSave(sourcePath, path, agentCampus, target);
  assert.equal(result.path, path);
  assert.deepEqual(result.addedPlugins, [notebook.id]);
  assert.deepEqual(result.addedNamespaces, ["notebook"]);
  assert.deepEqual(readFileSync(sourcePath), bytes);
  const after = stateAndLog(path);
  assert.deepEqual(after.state.filter(row => row.namespace !== "notebook"), rows.state);
  assert.deepEqual(after.events, rows.events);
  assert.deepEqual(after.receipts, rows.receipts);

  const migrated = await boot(target, path);
  try {
    assert.deepEqual(migrated.service<{ entries(): string[] }>(NOTEBOOK)!.entries(), ["初始说明"]);
    assert.deepEqual(migrated.execute(oldDialogue), receipt);
    assert.equal(migrated.history().length, 1);
    migrated.execute({ id: "new-note", type: "notebook.record", payload: "升级后继续游玩" });
  } finally { await migrated.close(); }
  const resumed = await boot(target, path);
  try {
    assert.deepEqual(resumed.service<{ entries(): string[] }>(NOTEBOOK)!.entries(), ["初始说明", "升级后继续游玩"]);
    assert.deepEqual(resumed.history().map(event => event.type), ["talk.spoke", "notebook.recorded"]);
  } finally { await resumed.close(); }
  const original = await boot(agentCampus, sourcePath);
  try {
    assert.equal(original.service(NOTEBOOK), undefined);
    assert.deepEqual(original.execute(oldDialogue), receipt);
  } finally { await original.close(); }
  await assert.rejects(boot(target, sourcePath), /composition_incompatible/);
  await assert.rejects(boot(agentCampus, path), /composition_incompatible/);
  assert.deepEqual(readdirSync(folder).sort(), ["source.sqlite", "upgraded.sqlite"]);
});

test("offline upgrade rejects changed plugins, mismatched source, and a failed verification without publishing", async t => {
  const { folder, sourcePath, path } = await sourceFile(t);
  const bytes = readFileSync(sourcePath);
  const changed = { ...target, plugins: [
    { ...target.plugins[0], module: { ...target.plugins[0].module, version: "99.0.0" } },
    ...target.plugins.slice(1),
  ] };
  await assert.rejects(upgradeAdditiveSave(sourcePath, path, agentCampus, changed), /save_upgrade_not_additive/);
  await assert.rejects(upgradeAdditiveSave(sourcePath, path, { ...agentCampus, id: "wrong-source" }, target), /save_upgrade_source_mismatch/);

  let mounts = 0;
  const unavailable: PluginModule = {
    ...notebook, apply(ctx, config) {
      if (++mounts === 2) throw Error("fixture_target_reopen_failed");
      notebook.apply(ctx, config);
    },
  };
  await assert.rejects(upgradeAdditiveSave(sourcePath, path, agentCampus, {
    ...target, plugins: [...agentCampus.plugins, { module: unavailable, config: null }],
  }), /fixture_target_reopen_failed/);
  assert.equal(mounts, 2);
  assert.equal(existsSync(path), false);
  assert.deepEqual(readdirSync(folder), ["source.sqlite"]);
  assert.deepEqual(readFileSync(sourcePath), bytes);
  assert.deepEqual((await upgradeAdditiveSave(sourcePath, path, agentCampus, target)).addedNamespaces, ["notebook"]);
});

test("offline upgrade refuses orphan journals and atomically publishes only one competing copy", async t => {
  const { folder, sourcePath, path } = await sourceFile(t);
  const journal = path + "-wal", contents = "existing file";
  writeFileSync(journal, contents);
  await assert.rejects(upgradeAdditiveSave(sourcePath, path, agentCampus, target), /save_upgrade_destination_exists/);
  assert.equal(readFileSync(journal, "utf8"), contents);
  assert.equal(existsSync(path), false);
  rmSync(journal);

  const results = await Promise.allSettled([
    upgradeAdditiveSave(sourcePath, path, agentCampus, target),
    upgradeAdditiveSave(sourcePath, path, agentCampus, target),
  ]);
  const rejected = results.filter(result => result.status === "rejected");
  assert.equal(rejected.length, 1, rejected.map(result => String(result.reason)).join("\n"));
  assert.match(String(rejected[0].reason), /save_upgrade_destination_exists/);
  const bytes = readFileSync(path);
  await assert.rejects(upgradeAdditiveSave(sourcePath, path, agentCampus, target), /save_upgrade_destination_exists/);
  assert.deepEqual(readFileSync(path), bytes);
  const migrated = await boot(target, path);
  try { assert.equal(migrated.history().length, 1); }
  finally { await migrated.close(); }
  assert.deepEqual(readdirSync(folder).sort(), ["source.sqlite", "upgraded.sqlite"]);
});

test("offline upgrade refuses to recreate missing source state from defaults", async t => {
  const { folder, sourcePath, path } = await sourceFile(t);
  const db = new DatabaseSync(sourcePath);
  try { db.exec("DELETE FROM state"); }
  finally { db.close(); }
  const bytes = readFileSync(sourcePath);

  await assert.rejects(upgradeAdditiveSave(sourcePath, path, agentCampus, target), /save_upgrade_source_namespaces_incompatible/);
  assert.deepEqual(readFileSync(sourcePath), bytes);
  assert.deepEqual(readdirSync(folder), ["source.sqlite"]);
});
