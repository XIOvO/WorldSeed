import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openVectorIndex } from "../src/adapters/vector-index.ts";
import type { EmbeddingV1 } from "../src/sdk/services/embedding.ts";
import type { VectorBatch, VectorEntry } from "../src/sdk/services/vector-recall.ts";

const item = (id: string, content: string, day = 1): VectorEntry => ({ id, day, content, evidenceIds: ["e-" + id] });
const a = item("private-id-A", "读书会"), b = item("B", "运动会", 2);
const batch = (entries: VectorEntry[], patch: Partial<VectorBatch> = {}): VectorBatch =>
  ({ actorId: "同桌", entries, signal: new AbortController().signal, current: () => true, ...patch });

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "vector-test-"));
  const file = join(dir, "cache.vectors.sqlite");
  const calls: string[][] = [];
  const encoder: EmbeddingV1 = {
    space: { provider: "fixture", model: "tiny", revision: "1", dimensions: 2 },
    async embed(texts) { calls.push([...texts]); return texts.map(x => x === b.content ? [0, 1] : [2, 0]); },
  };
  const options = { file, saveId: "save", branchId: "original", minCosine: 0.4 };
  const stores: ReturnType<typeof openVectorIndex>[] = [];
  const open = (changes = {}) => {
    const store = openVectorIndex({ ...options, ...changes });
    stores.push(store);
    return store;
  };
  t.after(() => {
    for (const s of stores) s.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { calls, file, encoder, open };
}

test("vector index: exact cosine, stable ties, day-only refresh, persistence and rebuild", async t => {
  const { file, calls, encoder, open } = fixture(t);
  const store = open(), items = [b, a, item("A", "其他")];
  const r = await store.prepare(batch(items, { text: "询问" }), encoder);
  assert.deepEqual(r, { encoded: 3, hits: [{ id: "A", relevance: 1 }, { id: a.id, relevance: 1 }] });
  assert.deepEqual(calls, [[b.content, a.content, "其他", "询问"]]);
  store.close();
  const bytes = readFileSync(file);
  for (const needle of ["private-id-A", "同桌", "读书会", "询问"]) assert.ok(!bytes.includes(needle));
  const resumed = open();
  assert.equal((await resumed.prepare(batch([b], { day: 2, text: b.content }), encoder)).encoded, 0);
  assert.deepEqual(calls.at(-1), [b.content]);
  assert.equal((await resumed.prepare(batch(items), encoder)).encoded, 0);
  assert.equal((await resumed.prepare(batch(items, { rebuild: true }), encoder)).encoded, 3);
  assert.deepEqual((await resumed.prepare(batch(items, { text: b.content }), encoder)).hits, [{ id: b.id, relevance: 1 }]);
  resumed.close();
  rmSync(file);
  assert.deepEqual(await open().prepare(batch(items, { text: "询问" }), encoder), r);
});

test("vector index: partition by save, branch, role and provider/model/revision; rollback and content edits", async t => {
  const { encoder, open } = fixture(t);
  const s = open();
  await s.prepare(batch([a, b]), encoder);
  for (const changes of [{ branchId: "fork" }, { saveId: "other" }]) {
    assert.equal((await open(changes).prepare(batch([a]), encoder)).encoded, 1);
  }
  assert.equal((await s.prepare(batch([a], { actorId: "班长" }), encoder)).encoded, 1);
  for (const patch of [{ revision: "2" }, { provider: "other" }, { model: "v2" }]) {
    const other = { ...encoder, space: { ...encoder.space, ...patch } };
    assert.equal((await s.prepare(batch([a]), other)).encoded, 1);
  }
  const rollback = await s.prepare(batch([a], { text: b.content }), encoder);
  assert.deepEqual(rollback, { encoded: 0, hits: [] });
  assert.equal((await s.prepare(batch([a, b]), encoder)).encoded, 1);
  const changed = { ...a, content: b.content };
  assert.equal((await s.prepare(batch([changed, b]), encoder)).encoded, 1);
  assert.equal((await s.prepare(batch([{ ...changed, evidenceIds: ["replacement"] }, b]), encoder)).encoded, 1);
  assert.deepEqual(await s.prepare(batch([]), encoder), { hits: [], encoded: 0 });
  assert.equal((await s.prepare(batch([a, b]), encoder)).encoded, 2);
});

test("vector index: corruption is repaired, unrelated databases refused without mutation", async t => {
  const { file, encoder, open } = fixture(t);
  const s = open();
  await s.prepare(batch([a, b]), encoder);
  const db = new DatabaseSync(file);
  db.exec("UPDATE vectors SET data=zeroblob(8) WHERE day=1");
  db.close();
  assert.equal((await s.prepare(batch([a, b]), encoder)).encoded, 1);
  assert.throws(() => open({ file: file + ".sqlite" }), /vector_config_invalid/);
  const foreign = file + ".vectors.sqlite", other = new DatabaseSync(foreign);
  other.exec("CREATE TABLE state(x); INSERT INTO state VALUES(5)");
  other.close();
  const before = readFileSync(foreign);
  assert.throws(() => open({ file: foreign }), /vector_store_incompatible/);
  assert.deepEqual(readFileSync(foreign), before);
});

test("vector index: batch failures and SQL errors publish no partial snapshot", async t => {
  const { file, encoder, open } = fixture(t);
  const s = open();
  await s.prepare(batch([a]), encoder);
  const entries = Array.from({ length: 70 }, (_, i) => item(String(i), "语句" + i));
  let n = 0;
  const fail = { ...encoder, async embed(texts: readonly string[]) {
    if (++n === 2) throw Error("offline");
    return encoder.embed(texts);
  } };
  await assert.rejects(s.prepare(batch(entries), fail), /offline/);
  assert.equal(n, 2);
  for (const bad of [[], [[NaN, 1]], [[0, 0]], [[1]]]) {
    await assert.rejects(s.prepare(batch([b]), { ...encoder, async embed() { return bad; } }), /vector_/);
  }
  assert.equal((await s.prepare(batch([a]), encoder)).encoded, 0);
  const db = new DatabaseSync(file);
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON vectors BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  await assert.rejects(s.prepare(batch([b]), encoder), /fixture/);
  db.exec("DROP TRIGGER refuse");
  db.close();
  assert.equal((await s.prepare(batch([a]), encoder)).encoded, 0);
  assert.equal((await s.prepare(batch(entries), encoder)).encoded, 70);
});

test("vector index: late encoder cannot replace newer data, revoked snapshot or closed connection", async t => {
  const { encoder, open } = fixture(t);
  const s = open(), second = open();
  for (const mode of ["race", "revoke", "abort", "close"]) {
    let release!: () => void, current = true;
    const waiting = new Promise<void>(r => { release = r; });
    const controller = new AbortController();
    const delayed = s.prepare(batch([a], { rebuild: true, signal: controller.signal, current: () => current }),
      { ...encoder, async embed(texts) { await waiting; return encoder.embed(texts); } });
    if (mode === "race") await second.prepare(batch([b]), encoder);
    if (mode === "revoke") current = false;
    if (mode === "abort") controller.abort();
    if (mode === "close") s.close();
    release();
    await assert.rejects(delayed, /vector_stale/);
    assert.equal((await second.prepare(batch([b]), encoder)).encoded, 0);
  }
});
