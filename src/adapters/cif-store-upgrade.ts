import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { boot } from "../host/boot.ts";
import { canonical, decodeState, encodeState } from "../kernel/kernel.ts";
import type { WorldProfile } from "../sdk/index.ts";
import { cifStore, playerLayout } from "./cif-store.ts";
import { publishSave, requireFreePath } from "./save-publication.ts";
import { requireSaveComposition } from "./save-upgrade-preview.ts";

const structure = (db: DatabaseSync) => JSON.stringify(db.prepare(
  "SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name").all());
const names = (db: DatabaseSync) => JSON.stringify(db.prepare("SELECT namespace FROM state ORDER BY namespace").all());

function convert(file: string, template: string) {
  const db = new DatabaseSync(file);
  let previous: DatabaseSync | undefined;
  try {
    previous = new DatabaseSync(template, { readOnly: true });
    db.exec("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE");
    requireSaveComposition(db, String(previous.prepare("SELECT value FROM meta WHERE key='composition'").get()!.value));
    if (structure(db) !== structure(previous) || names(db) !== names(previous) ||
        db.prepare("PRAGMA user_version").get()!.user_version !== 0 ||
        db.prepare("SELECT 1 FROM meta WHERE key<>'composition'").get() ||
        db.prepare("PRAGMA integrity_check").get()!.integrity_check !== "ok") throw Error("cif_upgrade_incompatible");
    db.exec(cifStore.schema);
    const select = db.prepare("SELECT value FROM state WHERE namespace=?");
    const update = db.prepare("UPDATE state SET value=? WHERE namespace=?");
    for (const [name, codec] of cifStore.codecs) {
      const row = select.get(name);
      if (!row) continue;
      const state = JSON.parse(String(row.value));
      const value = encodeState(db, codec, undefined, state);
      if (canonical(decodeState(db, codec, value)) !== canonical(state)) throw Error("cif_upgrade_lossy");
      update.run(value, name);
    }
    if (db.prepare("PRAGMA foreign_key_check").get() || db.prepare(`SELECT 1 FROM cif_evidence e
      LEFT JOIN events v ON v.sequence=e.event_sequence AND v.type=e.event_type
      WHERE v.sequence IS NULL LIMIT 1`).get()) throw Error("cif_upgrade_evidence_invalid");
    db.prepare("INSERT INTO meta VALUES('storage',?)").run(cifStore.id);
    db.exec("COMMIT");
  } finally {
    try { if (db.isTransaction) db.exec("ROLLBACK"); } finally { db.close(); previous?.close(); }
  }
}

/** Explicit offline conversion. Never writes to the original or replaces an existing destination. */
export async function upgradeCifSave(source: string, destination: string, profile: WorldProfile) {
  if (!source.trim() || !destination.trim() || [source, destination].includes(":memory:") || !playerLayout(profile))
    throw Error("cif_upgrade_invalid");
  const path = resolve(destination);
  requireFreePath(path, "save_upgrade_destination_exists");
  const dir = mkdtempSync(join(dirname(path), ".worldseed-cif-upgrade-"));
  try {
    const copy = join(dir, "copy.sqlite"), template = join(dir, "legacy.sqlite");
    const old = new DatabaseSync(resolve(source), { readOnly: true });
    try { await backup(old, copy); } finally { old.close(); }
    const probe = await boot(profile, template);
    await probe.close();
    convert(copy, template);
    const check = await boot(profile, copy, cifStore);
    await check.close();
    chmodSync(copy, 0o600);
    await publishSave(copy, path, "save_upgrade_destination_exists");
    return { path, storage: cifStore.id };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
