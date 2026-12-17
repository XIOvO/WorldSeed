import test from "node:test";
import assert from "node:assert/strict";
import { Kernel, type StateLayout } from "../src/kernel/kernel.ts";
import { cifStore } from "../src/adapters/cif-store.ts";
import { object, type Json } from "../src/sdk/index.ts";

test("independent row-backed module mixes with JSON, supports retry and rollback, never exposes cached references", () => {
  const layout: StateLayout = {
    id: "inventory.v1", version: 1, schema: "PRAGMA user_version=1; CREATE TABLE stock(n INTEGER NOT NULL) STRICT;",
    codecs: new Map([["stock", {
      write(db, previous, next) {
        if (!db.isTransaction) throw Error("outside_transaction");
        db.prepare(previous === undefined ? "INSERT INTO stock VALUES(?)" : "UPDATE stock SET n=?").run(Number(object(next).n));
        return null;
      },
      read(db) { return { n: Number(db.prepare("SELECT n FROM stock").get()!.n) }; },
    }]]),
  };
  const k = new Kernel(":memory:", "test", layout);
  try {
    const stock = k.registry.register({ namespace: "stock", initial: { n: 1 },
      commands: { "stock.add": (_, payload) => [{ type: "stock.added", payload }] },
      reducers: { "stock.added": (s, p) => ({ n: Number(object(s).n) + Number(p) }) } });
    let fail = true;
    k.registry.register({ namespace: "other", initial: null,
      commands: { "other.check": () => {
        assert.equal(object(stock.read()).n, 3);
        if (fail) throw Error("stop");
        return [{ type: "other.checked", payload: null }];
      } }, reducers: { "other.checked": () => true } });
    k.seal();
    const request = { id: "test-row", steps: [
      { type: "stock.add", mode: "sync", payload: 2 },
      { type: "other.check", mode: "sync", payload: null },
    ] } as const;
    function run() {
      const result = k.prepareGroup(request);
      return result.kind === "ready" ? k.executeGroup(result.ticket, [null, null]) : result.receipt;
    }
    assert.throws(run, /stop/);
    assert.equal(k.history().length, 0);
    assert.equal(object(stock.read()).n, 1);
    fail = false;
    const receipt = run();
    assert.deepEqual(run(), receipt);
    object(stock.read()).n = -1;
    assert.equal(object(stock.read()).n, 3);
    assert.equal(k.history().length, 2);
  } finally { k.close(); }
});

test("CIF storage rejects mutations to append-only evidence without leaving a partial event", () => {
  const k = new Kernel(":memory:", "evidence", cifStore);
  try {
    const evidence = k.registry.register({ namespace: "evidence", initial: { schemaVersion: 2, records: [], cursor: 0 },
      commands: { "evidence.add": (_, payload) => [{ type: "evidence.added", payload }] },
      reducers: { "evidence.added": (s, p) => {
        const records = object(s).records as Json[];
        if (p === null) records.length = 0;
        else records.push(p);
        return { schemaVersion: 2, records, cursor: records.length };
      } } });
    k.seal();
    const record = { sourceType: "talk.spoke", sourceSequence: 1, id: "1", time: null, location: null, audience: ["a"] };
    const first = k.execute({ id: "one", type: "evidence.add", payload: record });
    assert.throws(() => k.execute({ id: "two", type: "evidence.add", payload: null }), /cif_storage_invalid/);
    assert.deepEqual(k.history(), first.events);
    assert.deepEqual(object(evidence.read()).records, [record]);
  } finally { k.close(); }
});
