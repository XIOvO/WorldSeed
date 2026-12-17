import { playerLayout } from "./cif-store.ts";
import { DatabaseSync } from "node:sqlite";
import { boot } from "../host/boot.ts";
import { fingerprint } from "../kernel/kernel.ts";
import type { WorldProfile } from "../sdk/index.ts";

function manifest(profile: WorldProfile) {
  return profile.plugins.map(({ module, config }) => ({ id: module.id, version: module.version, config }));
}

export function planAdditiveSaveUpgrade(source: WorldProfile, target: WorldProfile) {
  const retained = manifest(source), proposed = manifest(target);
  if (proposed.length <= retained.length || fingerprint(proposed.slice(0, retained.length)) !== fingerprint(retained)) {
    throw Error("save_upgrade_not_additive");
  }
  return {
    from: fingerprint({ id: source.id, plugins: retained }),
    to: fingerprint({ id: target.id, plugins: proposed }),
    addedPlugins: proposed.slice(retained.length).map(plugin => plugin.id),
  };
}

export function requireSaveComposition(db: DatabaseSync, expected: string) {
  const composition = db.prepare("SELECT value FROM meta WHERE key='composition'").get()?.value;
  if (composition !== expected) throw Error("save_upgrade_source_mismatch");
}

/** Offline read-only preflight for append-only profile upgrades. */
export async function previewAdditiveSaveUpgrade(path: string, source: WorldProfile, target: WorldProfile) {
  const plan = planAdditiveSaveUpgrade(source, target);
  const db = new DatabaseSync(path, { readOnly: true });
  let layout: ReturnType<typeof playerLayout>;
  let inventory: { namespaces: string[]; events: number; receipts: number };
  try {
    db.exec("BEGIN");
    requireSaveComposition(db, plan.from);
    const marker = db.prepare("SELECT value FROM meta WHERE key='storage'").get();
    if (marker) {
      layout = playerLayout(target);
      if (!layout || layout.id !== marker.value || playerLayout(source)?.id !== layout.id)
        throw Error("storage_incompatible");
    }
    inventory = {
      namespaces: db.prepare("SELECT namespace FROM state ORDER BY namespace").all().map(row => String(row.namespace)),
      events: Number(db.prepare("SELECT count(*) AS n FROM events").get()!.n),
      receipts: Number(db.prepare("SELECT count(*) AS n FROM receipts").get()!.n),
    };
    db.exec("COMMIT");
  } finally { db.close(); }
  // Ordinary boot catches invalid service dependencies and duplicate domains.
  const probe = await boot(target, ":memory:", layout);
  await probe.close();
  return { ...plan, ...inventory, writableMigration: false as const };
}
