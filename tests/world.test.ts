import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { boot } from "../src/host/boot.ts";
import { campus, village } from "../src/worlds/profiles.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, string, type PluginModule, type WorldProfile } from "../src/sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../src/sdk/services/dialogue.ts";

const move = (id: string, destination: string) => ({ id, type: "move.go", payload: { destination } });
const talk = (id: string, character: string) => ({ id, type: "talk.say", payload: { character, text: "你好" } });

test("two worlds share the same plugins, retain independent saves and resume without duplicate actions", async () => {
  const root = mkdtempSync(join(tmpdir(), "world-seed-new-"));
  try {
    const a = join(root, "a.sqlite"), b = join(root, "b.sqlite");
    const school = await boot(campus, a);
    assert.equal(school.latestSequence(), 0);
    assert.deepEqual(school.historySince(0), []);
    for (const bad of [-1, NaN, Infinity, 0.5, 2**53]) assert.throws(() => school.historySince(bad), /event_cursor_invalid/);
    let recorded;
    try {
      assert.deepEqual(school.service<LocationV1>(LOCATION_V1)?.view(), { location: "教室", exits: ["图书馆"] });
      assert.throws(() => school.execute(talk("away", "管理员")), /character_unavailable/);
      assert.throws(() => school.execute(move("bad", "不存在")), /destination_unreachable/);
      school.execute(move("walk", "图书馆"));
      recorded = school.execute(talk("say", "管理员"));
      assert.deepEqual(school.execute(talk("say", "管理员")), recorded);
      assert.throws(() => school.execute(talk("say", "同桌")), /command_id_conflict/);
      assert.equal(school.history().length, 2);
      assert.equal(school.latestSequence(), 2);
      assert.deepEqual(school.historySince(1), recorded.events);
      assert.deepEqual(school.historySince(2), []);
      assert.deepEqual(school.historySince(999), []);
    } finally { await school.close(); }
    assert.throws(() => school.latestSequence(), /kernel_unavailable/);
    assert.throws(() => school.historySince(0), /kernel_unavailable/);
    const hash = () => createHash("sha256").update(readFileSync(a)).digest("hex");
    const before = hash();
    await assert.rejects(boot(village, a), /composition_incompatible/);
    assert.equal(hash(), before);
    const town = await boot(village, b);
    try {
      assert.equal(town.service<LocationV1>(LOCATION_V1)?.current(), "广场");
      assert.equal(town.execute(talk("say", "商人")).events[0].type, "talk.spoke");
      assert.equal(town.history().length, 1);
    } finally { await town.close(); }
    const reopened = await boot(campus, a);
    try {
      assert.equal(reopened.service<LocationV1>(LOCATION_V1)?.current(), "图书馆");
      assert.equal(reopened.service<DialogueV1>(DIALOGUE_V1)?.history().length, 1);
      assert.deepEqual(reopened.execute(talk("say", "管理员")), recorded);
      assert.equal(reopened.history().length, 2);
      assert.equal(reopened.latestSequence(), 2);
      assert.deepEqual(reopened.historySince(1), recorded.events);
    } finally { await reopened.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("replacement location provider uses the existing dialogue plugin unchanged; optional dialogue may be omitted", async () => {
  const alternate: PluginModule = { id: "alternate-location", version: "2.0.0", inject: [DOMAIN_REGISTRY], provides: [LOCATION_V1], apply(ctx) {
    const domain = domainRegistry(ctx).register({ namespace: "move", initial: { room: "图书馆" }, commands: {}, reducers: {} });
    ctx.effect(() => domain.dispose);
    const service: LocationV1 = { current: () => string(object(domain.read()).room), view: () => ({ location: "图书馆", exits: [] }) };
    ctx.provide(LOCATION_V1, service);
  } };
  const sameConsumer = campus.plugins[1];
  const replacement: WorldProfile = { id: "replacement", plugins: [{ module: alternate, config: null }, sameConsumer] };
  const world = await boot(replacement);
  try {
    assert.equal(world.service<LocationV1>(LOCATION_V1)?.current(), "图书馆");
    assert.deepEqual(world.service<DialogueV1>(DIALOGUE_V1)?.available(), ["管理员"]);
    assert.deepEqual(world.execute(talk("same-consumer", "管理员")).events[0].payload, { character: "管理员", player: "你好", reply: "欢迎，想找什么书？" });
  } finally { await world.close(); }
  const minimal = await boot({ id: "navigation-only", plugins: [campus.plugins[0]] });
  try {
    minimal.execute(move("move", "图书馆"));
    assert.equal(minimal.service<LocationV1>(LOCATION_V1)?.current(), "图书馆");
    assert.equal(minimal.service(DIALOGUE_V1), undefined);
    assert.throws(() => minimal.execute(talk("missing", "管理员")), /command_unavailable/);
  } finally { await minimal.close(); }
  await assert.rejects(boot({ id: "missing", plugins: [sameConsumer] }), /plugin_dependency_missing/);
});

test("compatible provider package upgrade needs no consumer change; incompatible service major is rejected", async () => {
  const original = campus.plugins[0];
  const consumer = campus.plugins[1];
  const upgraded: WorldProfile = { id: "upgrade", plugins: [{ module: { ...original.module, version: "1.1.0" }, config: original.config }, consumer] };
  const game = await boot(upgraded);
  try {
    assert.equal(game.execute(talk("upgrade", "同桌")).events[0].type, "talk.spoke");
    game.execute(move("walk", "图书馆"));
    assert.deepEqual(game.service<DialogueV1>(DIALOGUE_V1)?.available(), ["管理员"]);
  } finally { await game.close(); }
  const incompatible: WorldProfile = { id: "wrong-major", plugins: [{ module: { ...original.module, provides: ["world.location.v2"] }, config: original.config }, consumer] };
  await assert.rejects(boot(incompatible), /plugin_dependency_missing/);
});

test("cross-owner event and failed reducer roll back the whole turn and never write a receipt", async () => {
  const module: PluginModule = { id: "fixture", version: "1.0.0", inject: [DOMAIN_REGISTRY], provides: ["fixture.view.v1"], apply(ctx) {
    const domain = domainRegistry(ctx).register({ namespace: "fixture", initial: 0,
      commands: { "fixture.bad": () => [{ type: "fixture.add", payload: 1 }, { type: "other.add", payload: 5 }], "fixture.fail": () => [{ type: "fixture.add", payload: 1 }, { type: "fixture.error", payload: null }], "fixture.ok": () => [{ type: "fixture.add", payload: 2 }] },
      reducers: { "fixture.add": (state, amount) => Number(state) + Number(amount), "fixture.error": () => { throw new Error("fixture_failure"); } },
    });
    ctx.effect(() => domain.dispose);
    ctx.provide("fixture.view.v1", { read: domain.read });
  } };
  const game = await boot({ id: "fixture", plugins: [{ module, config: null }] });
  try {
    assert.throws(() => game.execute({ id: "retry", type: "fixture.bad", payload: null }), /event_owner_mismatch/);
    assert.throws(() => game.execute({ id: "retry", type: "fixture.fail", payload: null }), /fixture_failure/);
    assert.equal(game.service<{ read(): number }>("fixture.view.v1")?.read(), 0);
    assert.deepEqual(game.history(), []);
    assert.equal(game.latestSequence(), 0);
    const result = game.execute({ id: "retry", type: "fixture.ok", payload: null });
    assert.equal(result.revision, 1);
    assert.equal(game.service<{ read(): number }>("fixture.view.v1")?.read(), 2);
  } finally { await game.close(); }
});

test("Cordis cleans up earlier plugin effects on failed composition and rejects duplicate services before setup", { timeout: 3000 }, async () => {
  const log: string[] = [];
  const service = "fixture.lifecycle.v1";
  const provider: PluginModule = { id: "provider", version: "1.0.0", inject: [], provides: [service], apply(ctx) {
    log.push("start"); ctx.effect(() => () => { log.push("stop"); }); ctx.provide(service, {});
  } };
  const broken: PluginModule = { id: "broken", version: "1.0.0", inject: [service], provides: ["fixture.missing.v1"], apply() { throw new Error("fixture_setup_failed"); } };
  await assert.rejects(boot({ id: "duplicate", plugins: [{ module: provider, config: null }, { module: { ...provider, id: "copy" }, config: null }] }), /service_conflict/);
  assert.deepEqual(log, []);
  await assert.rejects(boot({ id: "broken", plugins: [{ module: provider, config: null }, { module: broken, config: null }] }), /fixture_setup_failed/);
  assert.deepEqual(log, ["start", "stop"]);
});
