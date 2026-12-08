import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { runTurn } from "../src/adapters/turn.ts";
import { characterCif, COGNITION_SOURCE } from "../src/plugins/character-cif/index.ts";
import { campusCifConfig, cifCampus } from "../src/worlds/cif-campus.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { CONTEXT_V1, type ContextQuery, type ContextSourceV1, type ContextV1 } from "../src/sdk/services/context.ts";
import { TURN_V1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { object, type Json, type PluginModule } from "../src/sdk/index.ts";

function actorQuery(actorId: string): ContextQuery { return { scope: "actor", actorId, location: "教室", visibleCharacterIds: ["同桌", "班长", actorId], playerText: "你好" }; }
function configCopy() { return structuredClone(campusCifConfig); }
const standalone = (config: Json = campusCifConfig) => ({ id: "cif-storage-fixture", plugins: [{ module: characterCif, config }] });
const speech = (text: string) => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text } }));

test("CIF validates, persists and reopens private baseline in the original SQLite state owner", async () => {
  const folder = mkdtempSync(join(tmpdir(), "world-seed-cif-"));
  try {
    const path = join(folder, "world.sqlite"), host = await boot(standalone(), path);
    let first;
    try {
      const source = host.service<ContextSourceV1>(COGNITION_SOURCE)!;
      first = source.read(actorQuery("同桌"));
      assert.ok(first.length >= 4);
      assert.ok(first.every(f => f.audience.kind === "actor" && f.audience.actorId === "同桌"));
      assert.ok(first.some(f => f.stability === "stable" && f.required && f.text.includes("让朋友安心")));
      assert.ok(first.some(f => f.text.includes("status=uncertain") && f.text.includes("not objective fact")));
      assert.equal(first.find(f => f.id === "identity-self")?.revision, "1");
      assert.ok(!JSON.stringify(first).includes("公平比讨好所有人更重要"));
      assert.ok(source.read(actorQuery("班长")).some(f => f.text.includes("公平比讨好所有人更重要")));
      assert.throws(() => source.read({ scope: "public" }), /cif_actor_unavailable/);
      assert.throws(() => source.read(actorQuery("未知")), /cif_actor_unavailable/);
      assert.throws(() => source.read({ ...actorQuery("同桌") as Extract<ContextQuery, {scope: "actor"}>, visibleCharacterIds: ["班长"] }), /cif_actor_unavailable/);
      first[0].text = "mutated local copy";
      assert.notEqual(source.read(actorQuery("同桌"))[0].text, first[0].text);
      first = source.read(actorQuery("同桌"));
      assert.throws(() => host.execute({ id: "illegal-write", type: "cognition.set", payload: {} }), /command_unavailable/);
      assert.deepEqual(host.history(), []);
    } finally { await host.close(); }
    // Test-only read of real on-disk bytes, not a production second SQLite connection.
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const record = db.prepare("SELECT value FROM state WHERE namespace = ?").get("cognition");
      const state = JSON.parse(String(record?.value));
      assert.equal(state.schemaVersion, 1); assert.equal(state.actors.length, 3);
      assert.deepEqual(state.actors[0].entries[0].sourceIds, ["campus-classmate-baseline"]);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events").get()?.n, 0);
    } finally { db.close(); }
    const saved = readFileSync(path);
    const changed = configCopy();
    const actors = object(changed).actors as Json[];
    object((object(actors[0]).entries as Json[])[0]).text = "新的初始人格";
    await assert.rejects(boot(standalone(changed), path), /composition_incompatible/);
    assert.deepEqual(readFileSync(path), saved);
    const reopened = await boot(standalone(), path);
    try { assert.deepEqual(reopened.service<ContextSourceV1>(COGNITION_SOURCE)!.read(actorQuery("同桌")), first); } finally { await reopened.close(); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test("CIF rejects duplicate, malformed, cross-actor source, unsupported type and invalid version baselines", async () => {
  const entry = (config: Json) => object((object((object(config).actors as Json[])[0]).entries as Json[])[0]);
  const cases: ((config: Json) => void)[] = [
    config => { const actors = object(config).actors as Json[]; actors.push(structuredClone(actors[0])); },
    config => { const entries = object((object(config).actors as Json[])[0]).entries as Json[]; entries.push(structuredClone(entries[0])); },
    config => { entry(config).sourceIds = []; },
    config => { entry(config).sourceIds = ["campus-monitor-baseline"]; },
    config => { entry(config).version = 0; },
    config => { entry(config).kind = "memory"; },
    config => { entry(config).text = " "; },
    config => { entry(config).evidence = ["invented-session-event"]; },
    config => { entry(config).section = "invalid"; },
  ];
  for (const mutate of cases) { const config = configCopy(); mutate(config); await assert.rejects(boot(standalone(config)), /cif_baseline_invalid/); }
});

test("real Pi faux receives each character's committed CIF through unchanged context builder and turn coordinator", async () => {
  const prompts: string[] = [];
  const faux = fauxProvider({ provider: "cif-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses([context => {
    const msg = context.messages[0]; assert.equal(msg.role, "user"); const prompt = msg.content as string; prompts.push(prompt);
    assert.ok(prompt.includes("让朋友安心")); assert.ok(!prompt.includes("公平比讨好所有人更重要"));
    assert.ok(prompt.includes("status=uncertain")); assert.ok(prompt.includes("Social model of 班长"));
    assert.ok(!prompt.includes("campus-classmate-baseline"));
    return speech("我可以帮忙。");
  }, context => {
    const msg = context.messages[0]; assert.equal(msg.role, "user"); const prompt = msg.content as string; prompts.push(prompt);
    assert.ok(prompt.includes("公平比讨好所有人更重要")); assert.ok(!prompt.includes("让朋友安心"));
    assert.ok(prompt.includes("我可以帮忙。")); return speech("我们先明确分工吧。");
  }]);
  const decision = { module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } };
  const host = await boot(cifCampus(decision));
  try {
    const result = await runTurn(host, host.service<TurnV1>(TURN_V1)!, { id: "cif-group", actors: ["同桌", "班长"], text: "大家一起准备活动吧" });
    assert.equal(result.failure, undefined); assert.equal(result.receipts.length, 2); assert.equal(prompts.length, 2);
    assert.ok(host.history().every(e => e.type === "talk.spoke"));
    assert.ok(!JSON.stringify(host.history()).includes("公平比讨好所有人更重要"));
  } finally { await host.close(); }
});

test("different cognition implementation uses the same service with unchanged builder and provider; omission leaves base game intact", async () => {
  const faux = fauxProvider({ provider: "other-cognition", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses([context => { const msg = context.messages[0]; assert.equal(msg.role, "user"); assert.ok(String(msg.content).includes("替代人格模型")); return speech("你好"); }]);
  const decision = { module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } };
  const alternate: PluginModule = { id: "alternate-cognition", version: "2", inject: [], provides: [COGNITION_SOURCE], apply(ctx) {
    const service: ContextSourceV1 = { read(query) { if (query.scope !== "actor") throw Error("actor_required"); return [{ id: "persona", revision: "1", audience: { kind: "actor", actorId: query.actorId }, stability: "stable", priority: 100, required: true, text: "替代人格模型" }]; } };
    ctx.provide(COGNITION_SOURCE, service);
  } };
  const original = cifCampus(decision);
  const host = await boot({ ...original, id: "alternate-cif-campus", plugins: original.plugins.map(p => p.module.id === characterCif.id ? { module: alternate, config: null } : p) });
  try { assert.equal((await runTurn(host, host.service<TurnV1>(TURN_V1)!, { id: "alt", actors: ["同桌"], text: "你好" })).failure, undefined); } finally { await host.close(); }
  const base = await boot(agentCampus);
  try { assert.equal(base.service<ContextV1>(CONTEXT_V1), undefined); assert.equal(base.service(COGNITION_SOURCE), undefined); assert.equal((await runTurn(base, base.service<TurnV1>(TURN_V1)!, { id: "base", actors: ["同桌"], text: "你好" })).failure, undefined); } finally { await base.close(); }
});
