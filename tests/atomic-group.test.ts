import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { boot } from "../src/host/boot.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, type PluginModule, type Json, type WorldProfile } from "../src/sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../src/sdk/services/prepared.ts";
import type { GroupPrepareResult, GroupRequest } from "../src/sdk/services/atomic-group.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { timedJapaneseWorld } from "../src/worlds/timed-campus.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";

const crashing = process.argv[2] === "--crash-fixture";
function counter(s: Json) { return Number(object(s).value); }
const first: PluginModule = { id: "first-fixture", version: "1", inject: [DOMAIN_REGISTRY], provides: ["first.view"], apply(ctx) {
  const d = domainRegistry(ctx).register({ namespace: "first", initial: { value: 0 }, commands: { "first.add": (_s,p) => [{ type: "first.added", payload: p }] }, reducers: { "first.added": (s,p) => ({ value: counter(s) + Number(p) }) } });
  ctx.effect(() => d.dispose); ctx.provide("first.view", () => counter(d.read()));
} };
const second: PluginModule = { id: "second-fixture", version: "1", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, "first.view"], provides: ["second.view"], apply(ctx) {
  const d = domainRegistry(ctx).register({ namespace: "second", initial: { value: 0 }, commands: {}, reducers: { "second.added": (_s,p) => {
    if (p === "crash" && crashing) process.exit(77);
    if (p === "fail") throw Error("second_failure");
    return { value: Number(p) };
  } } });
  ctx.effect(() => d.dispose);
  const remove = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register("second.complete", (_s, request, candidate) => {
    if (candidate === "foreign") return [{ type: "first.added", payload: 999 }];
    if ((ctx.get("first.view") as () => number)() !== Number(request)) throw Error("ordered_state_mismatch");
    return [{ type: "second.added", payload: candidate }];
  });
  ctx.effect(() => remove); ctx.provide("second.view", () => counter(d.read()));
} };
const profile: WorldProfile = { id: "group-fixture", plugins: [{ module: first, config: null }, { module: second, config: null }] };
const plan = (id: string): GroupRequest => ({ id, steps: [{ type: "first.add", mode: "sync", payload: 3 }, { type: "second.complete", mode: "prepared", payload: 3 }] });
const ticket = (r: GroupPrepareResult) => { assert.equal(r.kind, "ready"); return r.ticket; };
type Host = Awaited<ReturnType<typeof boot>>;
function views(h: Host) { return [h.service<() => number>("first.view")!(), h.service<() => number>("second.view")!()]; }

if (crashing) {
  const h = await boot(profile, process.argv[3]);
  h.executeGroup(ticket(h.prepareGroup(plan("crash"))), [null, "crash"]);
  process.exit(78); // the reducer must terminate first
} else {
  test("atomic group rolls back earlier writes on later owner failure, retries and replays", async () => {
    const dir = mkdtempSync(join(tmpdir(), "world-group-")), path = join(dir, "state.sqlite");
    try {
      const h = await boot(profile, path); let receipt;
      try {
        const req = plan("group"), pending = ticket(h.prepareGroup(req));
        (req.steps[0] as { payload: Json }).payload = 999;
        for (const [input, error] of [["fail", /second_failure/], ["foreign", /event_owner_mismatch/]] as const) {
          assert.throws(() => h.executeGroup(pending, [null, input]), error); assert.deepEqual(views(h), [0,0]); assert.deepEqual(h.history(), []);
        }
        assert.throws(() => h.executeGroup(pending, [1, 5]), /group_candidates_invalid/);
        assert.deepEqual(views(h), [0,0]); assert.equal(h.prepareGroup(plan("group")).kind, "ready");
        receipt = h.executeGroup(pending, [null, 5]);
        assert.deepEqual(views(h), [3,5]); assert.deepEqual(receipt.events.map(e => [e.commandId,e.type]), [["group","first.added"],["group","second.added"]]);
        assert.equal(receipt.revision, 2); assert.deepEqual(h.executeGroup(pending,[null,999]), receipt);
        assert.throws(() => h.prepareGroup(req), /command_id_conflict/);
        assert.throws(() => h.execute({id:"group",type:"first.add",payload:3}), /command_id_conflict/);
      } finally { await h.close(); }
      const reopened = await boot(profile,path);
      try { assert.deepEqual(views(reopened),[3,5]); assert.deepEqual(reopened.prepareGroup(plan("group")),{kind:"committed",receipt}); assert.equal(reopened.history().length,2); assert.equal(reopened.latestSequence(),2); assert.deepEqual(reopened.historySince(1),receipt.events.slice(1)); } finally { await reopened.close(); }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });

  test("atomic group fences stale, expired, cancelled, aborted and foreign tickets and invalid plans", async t => {
    const h = await boot(profile), other = await boot(profile);
    try {
      const stale = ticket(h.prepareGroup(plan("stale")));
      assert.throws(() => other.executeGroup(stale,[null,4]),/group_ticket_invalid/);
      assert.throws(() => h.executeGroup({...stale},[null,4]),/group_ticket_invalid/);
      h.execute({id:"legacy",type:"first.add",payload:0});
      assert.throws(() => h.executeGroup(stale,[null,4]),/prepared_stale/);
      const cancelled = ticket(h.prepareGroup(plan("cancel"))); h.cancelGroup(cancelled);
      assert.throws(() => h.executeGroup(cancelled,[null,4]),/prepared_cancelled/);
      const abort = new AbortController(), aborted = ticket(h.prepareGroup(plan("abort"),abort.signal)); abort.abort();
      assert.throws(() => h.executeGroup(aborted,[null,4]),/prepared_cancelled/);
      let now=100; t.mock.method(performance,"now",()=>now);
      const expired = ticket(h.prepareGroup(plan("expire"))); now+=60000;
      assert.throws(() => h.executeGroup(expired,[null,4]),/prepared_expired/);
      assert.throws(() => h.prepareGroup({id:"dup",steps:[plan("x").steps[0],plan("x").steps[0]]}),/group_owner_conflict/);
      assert.throws(() => h.prepareGroup({id:"missing",steps:[plan("x").steps[0],{type:"unknown.no",mode:"sync",payload:null}]}),/command_unavailable/);
      assert.throws(() => h.prepareGroup({id:"wrong-mode",steps:[plan("x").steps[0],{type:"second.complete",mode:"sync",payload:null}]}),/command_unavailable/);
      assert.throws(() => h.prepareGroup(plan("legacy")),/command_id_conflict/);
      assert.deepEqual(views(h),[0,0]); assert.equal(h.history().length,1);
      h.executeGroup(ticket(h.prepareGroup(plan("expire"))),[null,4]); assert.deepEqual(views(h),[3,4]);
    } finally { await h.close(); await other.close(); }
  });

  test("atomic group recovers actual abrupt process exit inside second reducer", async () => {
    const dir=mkdtempSync(join(tmpdir(),"world-group-crash-")), path=join(dir,"state.sqlite");
    try {
      const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),"--crash-fixture",path],{timeout:15000,encoding:"utf8"});
      assert.equal(child.error,undefined); assert.equal(child.status,77,child.stderr);
      const h=await boot(profile,path);
      try { assert.deepEqual(views(h),[0,0]); assert.deepEqual(h.history(),[]); h.executeGroup(ticket(h.prepareGroup(plan("crash"))),[null,2]); assert.deepEqual(views(h),[3,2]); } finally { await h.close(); }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  });

  test("unchanged feature owners participate via registered commands; no group-specific plugin registration", async () => {
    const h=await boot(timedJapaneseWorld(agentCampus));
    try {
      const req: GroupRequest={id:"atomic-test",steps:[{type:"move.go",mode:"sync",payload:{destination:"图书馆"}},{type:"clock.advance",mode:"sync",payload:{seconds:300}}]};
      const receipt=h.executeGroup(ticket(h.prepareGroup(req)),[null,null]);
      assert.deepEqual(receipt.events.map(e=>e.type),["move.arrived","clock.advanced"]);
      assert.equal(h.service<LocationV1>(LOCATION_V1)!.current(),"图书馆");
      assert.equal(h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view().time,"08:05:00");
      const other: GroupRequest={...req,id:"failed",steps:[{type:"move.go",mode:"sync",payload:{destination:"教室"}},{type:"clock.advance",mode:"sync",payload:{seconds:-1}}]};
      assert.throws(()=>h.executeGroup(ticket(h.prepareGroup(other)),[null,null]),/clock_invalid/);
      assert.equal(h.service<LocationV1>(LOCATION_V1)!.current(),"图书馆");
      assert.equal(h.history().length,2);
    } finally {await h.close();}
  });
}
