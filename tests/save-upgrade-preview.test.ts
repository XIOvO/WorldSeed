import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { previewAdditiveSaveUpgrade } from "../src/adapters/save-upgrade-preview.ts";
import { boot } from "../src/host/boot.ts";
import { DOMAIN_REGISTRY, domainRegistry, type PluginModule } from "../src/sdk/index.ts";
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
