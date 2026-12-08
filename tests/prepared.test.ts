import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { boot } from "../src/host/boot.ts";
import { campus } from "../src/worlds/profiles.ts";
import { DOMAIN_REGISTRY, domainRegistry, type PluginModule } from "../src/sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry, type PrepareResult } from "../src/sdk/services/prepared.ts";

const fixture: PluginModule = {
  id: "fixture", version: "1", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY], provides: ["fixture.view"],
  apply(ctx) {
    const domain = domainRegistry(ctx).register({ namespace: "fixture", initial: [], commands: {}, reducers: {
      "fixture.add": (state, payload) => { if (!Array.isArray(state)) throw Error("state_invalid"); return [...state, payload]; },
      "fixture.fail": () => { throw Error("fixture_failure"); },
    } });
    ctx.effect(() => domain.dispose);
    const registry = ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
    const dispose = registry.register("fixture.complete", (_state, request, candidate) => {
      const result = [{ type: "fixture.add", payload: { request, candidate } }];
      if (candidate === "fail") result.push({ type: "fixture.fail", payload: { request, candidate } });
      if (candidate === "foreign") result.push({ type: "move.moved", payload: { request, candidate } });
      return result;
    });
    ctx.effect(() => dispose);
    ctx.provide("fixture.view", domain.read);
  },
};
const profile = { id: "fixture-world", plugins: [...campus.plugins, { module: fixture, config: null }] };
const request = (id: string) => ({ id, type: "fixture.complete", payload: { text: "original" } });
function ticket(result: PrepareResult) { assert.equal(result.kind, "ready"); return result.ticket; }

test("prepared requests snapshot input, commit once, replay original receipt and reject public candidate writes", async () => {
  const host = await boot(profile);
  try {
    const command = request("one");
    const pending = ticket(host.prepare(command));
    command.payload.text = "mutated";
    assert.throws(() => host.execute(command), /command_unavailable/);
    assert.throws(() => host.executePrepared({ revision: pending.revision }, "forged"), /prepared_invalid/);
    const receipt = host.executePrepared(pending, "ok");
    assert.deepEqual(receipt.events[0].payload, { request: { text: "original" }, candidate: "ok" });
    assert.deepEqual(host.executePrepared(pending, "different"), receipt);
    assert.deepEqual(host.prepare(request("one")), { kind: "committed", receipt });
    assert.throws(() => host.prepare(command), /command_id_conflict/);
    assert.equal(host.history().length, 1);
  } finally { await host.close(); }
});

test("await leaves SQLite writable; stale, cancelled, aborted, and foreign tickets never commit", async () => {
  const root = mkdtempSync(join(tmpdir(), "world-seed-prepared-"));
  try {
    const path = join(root, "world.sqlite");
    const host = await boot(profile, path);
    const other = await boot(profile);
    let stale;
    try {
      stale = ticket(host.prepare(request("late")));
      const pending = Promise.resolve().then(() => host.executePrepared(stale!, "late-result"));
      host.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } });
      await assert.rejects(pending, /prepared_stale/);
      assert.throws(() => other.executePrepared(stale!, "foreign"), /prepared_invalid/);
      const cancelled = ticket(host.prepare(request("cancel")));
      host.cancelPrepared(cancelled);
      assert.throws(() => host.executePrepared(cancelled, "no"), /prepared_cancelled/);
      const abort = new AbortController();
      const aborted = ticket(host.prepare(request("abort"), abort.signal));
      abort.abort();
      assert.throws(() => host.executePrepared(aborted, "no"), /prepared_cancelled/);
      assert.throws(() => host.prepare(request("abort"), abort.signal), /prepared_cancelled/);
      assert.deepEqual(host.service<() => unknown>("fixture.view")?.(), []);
      assert.equal(host.history().length, 1);
      host.executePrepared(ticket(host.prepare(request("late"))), "fresh");
    } finally { await host.close(); await other.close(); }
    assert.throws(() => host.executePrepared(stale!, "closed"), /host_closed/);
    const reopened = await boot(profile, path);
    try {
      assert.throws(() => reopened.executePrepared(stale!, "reopened"), /prepared_invalid/);
      assert.equal(reopened.prepare(request("late")).kind, "committed");
      assert.equal(reopened.history().length, 2);
    } finally { await reopened.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("prepared settlement shares the original owner and atomic rollback", async () => {
  const host = await boot(profile);
  try {
    const pending = ticket(host.prepare(request("rollback")));
    assert.throws(() => host.executePrepared(pending, "fail"), /fixture_failure/);
    assert.throws(() => host.executePrepared(pending, "foreign"), /event_owner_mismatch/);
    assert.deepEqual(host.history(), []);
    assert.deepEqual(host.service<() => unknown>("fixture.view")?.(), []);
    assert.equal(host.prepare(request("rollback")).kind, "ready");
    assert.equal(host.executePrepared(pending, "ok").revision, 1);
  } finally { await host.close(); }
});

test("expired ticket rejects without a receipt and can be prepared again", async t => {
  const host = await boot(profile);
  try {
    let now = 100;
    t.mock.method(performance, "now", () => now);
    const pending = ticket(host.prepare(request("expire")));
    now += 60_000;
    assert.throws(() => host.executePrepared(pending, "late"), /prepared_expired/);
    assert.deepEqual(host.history(), []);
    assert.equal(host.executePrepared(ticket(host.prepare(request("expire"))), "fresh").revision, 1);
  } finally { await host.close(); }
});
