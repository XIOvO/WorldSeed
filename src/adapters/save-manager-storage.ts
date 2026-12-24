import { createHash, randomUUID } from "node:crypto";
import { createReadStream, lstatSync, mkdirSync, unlinkSync, rmdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fingerprint } from "../kernel/kernel.ts";
import type { WorldProfile } from "../sdk/index.ts";

export interface SaveRecord {
  readonly number: number;
  readonly kind: "branch" | "checkpoint";
  readonly label: string;
  readonly saveId: string;
  readonly branchId: string;
  readonly parent: number | null;
  readonly createdAt: string;
  readonly initialRevision: number;
  readonly composition: string;
}
export type Stored = SaveRecord & { key: string; digest: string | null };
type Draft = Omit<Stored, "number" | "createdAt">;

export function composition(profile: WorldProfile) {
  return fingerprint({ id: profile.id, plugins: profile.plugins.map(({ module, config }) =>
    ({ id: module.id, version: module.version, config })) });
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sidecars = ["-journal", "-wal", "-shm"];
function regular(path: string, required: boolean) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat ? !stat.isFile() || stat.nlink !== 1 : required) throw Error("save_file_unavailable");
}
function checkFiles(path: string, immutable: boolean) {
  regular(path, true);
  for (const suffix of sidecars) {
    if (immutable && lstatSync(path + suffix, { throwIfNoEntry: false })) throw Error("save_snapshot_journal");
    regular(path + suffix, false);
  }
}

async function sha256(path: string) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest("hex");
}
// Read only player-entered fields. This never mounts or upgrades the source world.
export function readOpeningFields(file:string, fields:readonly string[]){
  checkFiles(file,false);
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const row=db.prepare("SELECT value FROM state WHERE namespace='opening' AND length(value)<=131072").get();
    if(typeof row?.value!=="string")return null;
    const data=JSON.parse(row.value)?.answers;
    if(!data||typeof data!=="object")return null;
    const answers:Record<string,string>={};
    for(const field of fields){
      const v=data[field];
      if(typeof v==="string"&&v.length<=4000&&v!=="未填写")answers[field]=v;
    }
    return Object.keys(answers).length?answers:null;
  }finally{db.close()}
}

export function inspectSave(file: string, expected: string, immutable = false) {
  checkFiles(file, immutable);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") throw Error("save_integrity_failed");
    if (db.prepare("SELECT value FROM meta WHERE key='composition'").get()?.value !== expected)
      throw Error("composition_incompatible");
    const row = db.prepare("SELECT count(*) AS n, min(sequence) AS first, coalesce(max(sequence),0) AS rev FROM events").get()!;
    if (row.n !== row.rev || (row.n !== 0 && row.first !== 1) || !Number.isSafeInteger(row.rev)) throw Error("save_revision_invalid");
    for (const [table, column] of [["state", "value"], ["receipts", "value"], ["events", "payload"]]) {
      if (db.prepare("SELECT 1 FROM " + table + " WHERE NOT json_valid(" + column + ") LIMIT 1").get()) throw Error("save_json_invalid");
    }
    return Number(row.rev);
  } finally { db.close(); }
}

export async function verifySource(file: string, row: Stored) {
  const fixed = row.kind === "checkpoint";
  checkFiles(file, fixed);
  if (fixed && await sha256(file) !== row.digest) throw Error("save_snapshot_changed");
  const revision = inspectSave(file, row.composition, fixed);
  if (fixed ? revision !== row.initialRevision : revision < row.initialRevision) throw Error("save_progress_invalid");
  return revision;
}

/** SQLite backup reads a committed database image. Never copy a live database as raw bytes. */
export async function copySave(source: string, destination: string, expected: string, snapshot?: Stored) {
  checkFiles(source, !!snapshot);
  if (snapshot && (snapshot.kind !== "checkpoint" || await sha256(source) !== snapshot.digest))
    throw Error("save_snapshot_changed");
  const original = new DatabaseSync(source, { readOnly: true });
  try {
    if (original.prepare("SELECT value FROM meta WHERE key='composition'").get()?.value !== expected)
      throw Error("composition_incompatible");
    await backup(original, destination);
  } finally { original.close(); }
  const revision = inspectSave(destination, expected, true);
  if (snapshot && (revision !== snapshot.initialRevision || await sha256(source) !== snapshot.digest))
    throw Error("save_snapshot_changed");
  return { revision, digest: snapshot ? null : await sha256(destination) };
}

export function visible({ key: _key, digest: _digest, ...record }: Stored): SaveRecord {
  return Object.freeze(record);
}

/** The catalog owns lineage and visibility only. An unpublished directory is never a playable save. */
export function openCatalog(directory: string) {
  const root = resolve(directory);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw Error("save_root_invalid");
  const catalog = join(root, "catalog.sqlite"), lock = join(root, "session.lock.sqlite");
  regular(lock, false);
  regular(catalog, false);
  const lease = new DatabaseSync(lock);
  try {
    // Keep this lock on a dedicated empty file. Process exit releases it, including after a crash.
    lease.exec("BEGIN IMMEDIATE");
  } catch (e) {
    lease.close();
    if ((e as { errcode?: number }).errcode === 5) throw Error("save_library_busy");
    throw e;
  }
  function initialize() {
    const db = new DatabaseSync(catalog);
    try {
      const magic = db.prepare("PRAGMA application_id").get()!.application_id;
      const version = db.prepare("PRAGMA user_version").get()!.user_version;
      if (magic === 0 && version === 0 && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
        db.exec(`BEGIN IMMEDIATE;
          PRAGMA application_id=1465074481;
          PRAGMA user_version=1;
          CREATE TABLE records(
            number INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('branch','checkpoint')),
            label TEXT NOT NULL, saveId TEXT NOT NULL, branchId TEXT NOT NULL,
            parent INTEGER REFERENCES records(number), createdAt TEXT NOT NULL,
            initialRevision INTEGER NOT NULL, composition TEXT NOT NULL, key TEXT UNIQUE NOT NULL, digest TEXT,
            CHECK((kind='branch' AND digest IS NULL) OR (kind='checkpoint' AND digest IS NOT NULL))
          ) STRICT;
          CREATE TABLE selection(slot INTEGER PRIMARY KEY CHECK(slot=1), number INTEGER NOT NULL REFERENCES records(number)) STRICT;
          COMMIT;`);
      } else if (magic !== 1465074481 || version !== 1) throw Error("save_catalog_incompatible");
      return db;
    } catch (error) { db.close(); throw error; }
  }
  let db: DatabaseSync;
  try { db = initialize(); } catch (e) { lease.close(); throw e; }
  function get(number: number, kind?: Stored["kind"]) {
    if (!Number.isSafeInteger(number) || number < 1) throw Error("save_number_invalid");
    const row = db.prepare("SELECT * FROM records WHERE number=?").get(number) as unknown as Stored;
    if (!row || (kind && row.kind !== kind) || !uuid.test(row.key) || !uuid.test(row.saveId) || !uuid.test(row.branchId)) throw Error("save_not_found");
    return row;
  }
  function path(key: string) {
    if (!uuid.test(key) || !lstatSync(join(root, key)).isDirectory()) throw Error("save_directory_invalid");
    return join(root, key, "world.sqlite");
  }
  function select(number: number) {
    db.prepare("INSERT OR REPLACE INTO selection(slot,number) VALUES(1,?)").run(number);
  }
  function publish(item: Draft, { activate = true } = {}) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const { kind, label, saveId, branchId, parent, initialRevision, composition, key, digest } = item;
      const result = db.prepare("INSERT INTO records VALUES(NULL,?,?,?,?,?,?,?,?,?,?)")
        .run(kind, label, saveId, branchId, parent, new Date().toISOString(), initialRevision, composition, key, digest);
      const row = get(Number(result.lastInsertRowid), kind);
      if (activate && kind === "branch") select(row.number);
      db.exec("COMMIT");
      return row;
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  function reserve() {
    const key = randomUUID(), folder = join(root, key);
    mkdirSync(folder, { mode: 0o700 });
    const file = path(key);
    return { key, file, discard() {
      // Only this newly allocated, unpublished directory and its known files can be removed.
      for (const suffix of ["", ...sidecars]) {
        if (lstatSync(file + suffix, { throwIfNoEntry: false })?.isFile()) unlinkSync(file + suffix);
      }
      rmdirSync(folder);
    } };
  }
  function remove(number: number) {
    const row = get(number);
    const folder = join(root, row.key);
    const file = join(folder, "world.sqlite");
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE records SET parent=? WHERE parent=?").run(row.parent, number);
      const selected = db.prepare("SELECT number FROM selection WHERE slot=1").get()?.number as number | undefined;
      if (selected === number) {
        db.prepare("DELETE FROM selection WHERE slot=1").run();
      }
      db.prepare("DELETE FROM records WHERE number=?").run(number);
      if (selected === number) {
        const fallback = db.prepare("SELECT number FROM records WHERE kind='branch' ORDER BY number DESC LIMIT 1").get()?.number as number | undefined;
        if (fallback !== undefined) select(fallback);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    try {
      for (const suffix of ["", ...sidecars]) {
        if (lstatSync(file + suffix, { throwIfNoEntry: false })?.isFile()) unlinkSync(file + suffix);
      }
      if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) rmdirSync(folder);
    } catch {
      // Directory cleanup is best-effort after catalog commit.
    }
    return visible(row);
  }
  return {
    root, reserve, get, path, publish, select, remove,
    list: () => (db.prepare("SELECT * FROM records ORDER BY number").all() as unknown as Stored[]).map(visible),
    last: () => db.prepare("SELECT number FROM selection WHERE slot=1").get()?.number as number | undefined,
    close() { try { db.close(); } finally { lease.close(); } },
  };
}
