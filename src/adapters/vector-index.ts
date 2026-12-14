import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { EmbeddingSpace } from "../sdk/services/embedding.ts";
import type { VectorEntry, VectorHit, VectorStore } from "../sdk/services/vector-recall.ts";

export interface IndexOptions {
  file: string;
  saveId: string;
  branchId: string;
  minCosine: number;
}

const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const valid = (v: string) => typeof v === "string" && v.trim().length > 0 && v.length <= 4096;
const digest = (e: VectorEntry) => hash([e.day, e.content, e.evidenceIds]);
const magic = 0x57535631; // WSV1

function spaceKey({ provider, model, revision, dimensions }: EmbeddingSpace) {
  if (![provider, model, revision].every(valid) || !Number.isInteger(dimensions) || dimensions < 1 || dimensions > 8192)
    throw Error("vector_space_invalid");
  return hash([provider, model, revision, dimensions, "raw-l1-f32le-v1"]);
}
function unit(input: ArrayLike<number>, width: number) {
  if (!input || input.length !== width) throw Error("vector_width_invalid");
  const out = new Float32Array(width);
  let sum = 0;
  for (let i = 0; i < width; i++) {
    if (!Number.isFinite(input[i])) throw Error("vector_invalid");
    out[i] = input[i];
    sum += out[i] * out[i];
  }
  if (!Number.isFinite(sum) || sum === 0) throw Error("vector_invalid");
  const length = Math.sqrt(sum);
  for (let i = 0; i < width; i++) out[i] /= length;
  return out;
}
function pack(vector: Float32Array) {
  const data = Buffer.alloc(vector.byteLength);
  vector.forEach((v, i) => data.writeFloatLE(v, i * 4));
  return data;
}
function checksum(key: string, fingerprint: string, data: Uint8Array) {
  return createHash("sha256").update(key).update(fingerprint).update(data).digest("hex");
}
function unpack(value: Uint8Array, width: number) {
  if (value.byteLength !== width * 4) return;
  const data = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  const v = new Float32Array(width);
  for (let i = 0; i < width; i++) v[i] = data.readFloatLE(i * 4);
  try { return unit(v, width); } catch { return; }
}

function initialize(db: DatabaseSync) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const id = db.prepare("PRAGMA application_id").get()!.application_id;
    const version = db.prepare("PRAGMA user_version").get()!.user_version;
    if (id === 0 && version === 0 && !db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get()) {
      db.exec(`PRAGMA application_id=${magic}; PRAGMA user_version=1;
        CREATE TABLE generations(scope TEXT PRIMARY KEY, epoch INTEGER NOT NULL) STRICT;
        CREATE TABLE vectors(scope TEXT NOT NULL, entry TEXT NOT NULL, day INTEGER NOT NULL,
          digest TEXT NOT NULL, data BLOB NOT NULL, checksum TEXT NOT NULL, PRIMARY KEY(scope,entry)) STRICT;`);
    } else if (id !== magic || version !== 1) throw Error("vector_store_incompatible");
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

/** Dedicated, disposable sidecar. No world tables, text, credentials, or query vectors. */
export function openVectorIndex({ file, saveId, branchId, minCosine }: IndexOptions): VectorStore {
  if (!valid(saveId) || !valid(branchId) || !Number.isFinite(minCosine) || minCosine < 0 || minCosine > 1 ||
      typeof file !== "string" || !file.endsWith(".vectors.sqlite")) throw Error("vector_config_invalid");
  const db = new DatabaseSync(file);
  try { initialize(db); } catch (error) { db.close(); throw error; }
  let closed = false;
  const epoch = (key: string) => db.prepare("SELECT epoch FROM generations WHERE scope=?").get(key)?.epoch ?? 0;
  return {
    close() { if (!closed) { closed = true; db.close(); } },
    async prepare(batch, encoder) {
      const { actorId, day, text, signal, rebuild } = batch;
      if (!valid(actorId) || (day !== undefined && (!Number.isSafeInteger(day) || day < 1))) throw Error("vector_scope_invalid");
      if (text !== undefined && (!text.trim() || text.length > 32768)) throw Error("vector_query_invalid");
      const key = spaceKey(encoder.space), width = encoder.space.dimensions;
      const scope = hash([saveId, branchId, actorId, key]);
      const entries = structuredClone(batch.entries);
      const live = new Map<string, VectorEntry>();
      for (const e of entries) {
        const token = hash(e.id);
        if (!valid(e.id) || !Number.isSafeInteger(e.day) || e.day < 1 || (day !== undefined && e.day !== day) ||
            !e.content.trim() || e.content.length > 32768 || live.has(token)) throw Error("vector_entry_invalid");
        live.set(token, e);
      }
      const guard = () => {
        if (closed || signal.aborted || spaceKey(encoder.space) !== key || !batch.current()) throw Error("vector_stale");
      };
      guard();
      const version = epoch(scope);
      const rows = day === undefined ? db.prepare("SELECT * FROM vectors WHERE scope=?").iterate(scope)
        : db.prepare("SELECT * FROM vectors WHERE scope=? AND day=?").iterate(scope, day);
      const removed: string[] = [];
      const pool = new Map<string, Float32Array>();
      for (const row of rows) {
        const token = String(row.entry), e = live.get(token);
        if (!e) { removed.push(token); continue; }
        if (rebuild || row.digest !== digest(e) || row.day !== e.day || !(row.data instanceof Uint8Array)) continue;
        if (checksum(scope + token, String(row.digest), row.data) !== row.checksum) continue;
        const v = unpack(row.data, width);
        if (v) pool.set(e.id, v);
      }
      const missing = entries.filter(e => !pool.has(e.id));
      let query: Float32Array | undefined;
      const pending = missing.map(e => ({ id: e.id, content: e.content }));
      if (text !== undefined && entries.length) pending.push({ id: "", content: text });
      for (let start = 0; start < pending.length;) {
        const group: typeof pending = [];
        let size = 0;
        while (start < pending.length && group.length < 64 && size + pending[start].content.length <= 131072) {
          const item = pending[start++];
          group.push(item);
          size += item.content.length;
        }
        guard();
        const result = await encoder.embed(group.map(e => e.content), signal);
        guard();
        if (result.length !== group.length) throw Error("vector_batch_invalid");
        group.forEach((e, i) => {
          const v = unit(result[i], width);
          if (e.id) pool.set(e.id, v); else query = v;
        });
      }
      // Never await in SQLite. Reject delayed work after another connection publishes a new snapshot.
      guard();
      if (epoch(scope) !== version) throw Error("vector_stale");
      if (missing.length || removed.length || rebuild) {
        db.exec("BEGIN IMMEDIATE");
        try {
          if (epoch(scope) !== version) throw Error("vector_stale");
          const del = db.prepare("DELETE FROM vectors WHERE scope=? AND entry=?");
          for (const id of removed) del.run(scope, id);
          const put = db.prepare("INSERT OR REPLACE INTO vectors(scope,entry,day,digest,data,checksum) VALUES (?,?,?,?,?,?)");
          for (const e of missing) {
            const data = pack(pool.get(e.id)!), token = hash(e.id), fp = digest(e);
            put.run(scope, token, e.day, fp, data, checksum(scope + token, fp, data));
          }
          db.prepare("INSERT INTO generations VALUES(?,1) ON CONFLICT(scope) DO UPDATE SET epoch=epoch+1").run(scope);
          db.exec("COMMIT");
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      }
      const hits: VectorHit[] = [];
      if (query) for (const [id, v] of pool) {
        let score = 0;
        for (let i = 0; i < width; i++) score += v[i] * query[i];
        if (score >= minCosine) hits.push({ id, relevance: Math.min(1, score) });
      }
      hits.sort((a, b) => b.relevance - a.relevance || (a.id < b.id ? -1 : 1));
      return { encoded: missing.length, hits: hits.slice(0, 40) };
    },
  };
}
