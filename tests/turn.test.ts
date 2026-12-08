import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "../src/host/boot.ts";
import { runTurn } from "../src/adapters/turn.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { turnCoordinator } from "../src/plugins/turn-coordinator/index.ts";
import { SPEECH_CAPABILITY } from "../src/plugins/dialogue-agent/index.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../src/sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../src/sdk/services/prepared.ts";
import { DECISION_V1, TURN_V1, type ActionCapability, type DecisionV1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../src/sdk/services/dialogue.ts";
const request = { id: "group", actors: ["同桌", "班长"], text: "你好" };
const service = (host: Awaited<ReturnType<typeof boot>>) => host.service<TurnV1>(TURN_V1)!;
const alternate = (decide: DecisionV1["decide"]): PluginModule => ({ id: "test-decision", version: "1", inject: [], provides: [DECISION_V1], apply(ctx) { ctx.provide(DECISION_V1, { decide }); } });
const withProvider = (provider: PluginModule) => ({ ...agentCampus, id: "test-turn", plugins: [...agentCampus.plugins.slice(0, 2), { module: provider, config: null }, agentCampus.plugins.at(-1)!] });

test("multi-actor Rule turn persists and replays in real SQLite, no duplicate facts", async () => {
  const folder = mkdtempSync(join(tmpdir(), "world-seed-turn-"));
  try {
    const path = join(folder, "world.sqlite"), host = await boot(agentCampus, path);
    let result;
    try {
      result = await runTurn(host, service(host), request);
      assert.equal(result.failure, undefined);
      assert.equal(result.receipts.length, 2);
      assert.equal(host.service<DialogueV1>(DIALOGUE_V1)?.history()[1].character, "班长");
    } finally { await host.close(); }
    const reopened = await boot(agentCampus, path);
    try {
      assert.deepEqual(await runTurn(reopened, service(reopened), request), result);
      assert.equal((await runTurn(reopened, service(reopened), { ...request, actors: [...request.actors].reverse() })).failure?.reason, "command_id_conflict");
      assert.equal(reopened.history().length, 2);
    } finally { await reopened.close(); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test("replacement provider sees earlier committed speech but never other private profiles or distant dialogue", async () => {
  const seen: string[] = [];
  const host = await boot(withProvider(alternate(async (obs, actions) => {
    assert.equal(actions[0].id, "dialogue.speak.v1");
    assert.equal(Object.hasOwn(actions[0], "commandType"), false);
    if (obs.self.id === "班长") assert.deepEqual(obs.recentPublicDialogue.map(t => t.reply), ["同桌发言"]);
    if (obs.self.id === "管理员") assert.deepEqual(obs.recentPublicDialogue, []);
    assert.ok(!JSON.stringify(obs).includes(obs.self.id === "同桌" ? "认真负责" : "热心同桌"));
    seen.push(obs.self.id);
    return { capability: actions[0].id, args: { text: `${obs.self.id}发言` } };
  })));
  try {
    assert.equal((await runTurn(host, service(host), request)).failure, undefined);
    assert.equal((await runTurn(host, service(host), { id: "hidden", actors: ["管理员"], text: "hi" })).failure?.reason, "character_unavailable");
    host.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } });
    assert.equal((await runTurn(host, service(host), { id: "library", actors: ["管理员"], text: "hi" })).failure, undefined);
    assert.deepEqual(seen, ["同桌", "班长", "管理员"]);
  } finally { await host.close(); }
});

test("partial failure preserves first actor, retry skips its inference, late result cannot write", async () => {
  let fail = true, count = 0;
  const host = await boot(withProvider(alternate(async (obs) => {
    count++;
    if (obs.self.id === "班长" && fail) throw Error("provider_failed");
    return { capability: "dialogue.speak.v1", args: { text: "ok" } };
  })));
  try {
    const first = await runTurn(host, service(host), request);
    assert.equal(first.receipts.length, 1); assert.equal(first.failure?.reason, "provider_failed");
    fail = false;
    assert.equal((await runTurn(host, service(host), request)).receipts.length, 2);
    assert.equal(count, 3); assert.equal(host.history().length, 2);
  } finally { await host.close(); }
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const late = await boot(withProvider(alternate(async () => { await wait; return { capability: "dialogue.speak.v1", args: { text: "late" } }; })));
  try {
    const pending = runTurn(late, service(late), request);
    late.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } });
    release();
    assert.equal((await pending).failure?.reason, "prepared_stale");
    assert.equal(late.history().length, 1);
  } finally { await late.close(); }
});

test("new feature capability is dynamically offered and settled by its own namespace; replay chooses original alternative", async () => {
  const WAVE = "world.capability.wave.v1";
  const wave: PluginModule = { id: "wave", version: "1", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY], provides: [WAVE], apply(ctx) {
    const domain = domainRegistry(ctx).register({ namespace: "wave", initial: [], commands: {}, reducers: { "wave.waved": (s, p) => [...s as Json[], p] } });
    ctx.effect(() => domain.dispose);
    const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register("wave.do", (_state, request, args) => [{ type: "wave.waved", payload: { actor: string(object(request).actor), style: string(object(args).style) } }]);
    ctx.effect(() => dispose);
    const capability: ActionCapability = { commandType: "wave.do", descriptor: { id: "wave.gesture.v1", description: "Wave hello", fields: [{ name: "style", description: "Gesture style", maxLength: 20 }] }, available: () => true };
    ctx.provide(WAVE, capability);
  } };
  let calls = 0;
  const provider = alternate(async (_obs, actions) => { calls++; const action = actions.at(-1)!; return { capability: action.id, args: Object.fromEntries(action.fields.map(f => [f.name, "friendly"])) }; });
  const baseline = await boot(withProvider(provider));
  try { assert.equal((await runTurn(baseline, service(baseline), request)).receipts[0].events[0].type, "talk.spoke"); } finally { await baseline.close(); }
  calls = 0;
  const capabilities = [SPEECH_CAPABILITY, WAVE];
  const host = await boot({ id: "wave", plugins: [...agentCampus.plugins.slice(0, 2), { module: wave, config: null }, { module: provider, config: null }, { module: turnCoordinator(capabilities), config: { capabilities } }] });
  try {
    const result = await runTurn(host, service(host), request);
    assert.equal(result.failure, undefined); assert.equal(result.receipts[0].events[0].type, "wave.waved");
    assert.deepEqual(await runTurn(host, service(host), request), result);
    assert.equal(calls, 2); assert.equal(host.history().length, 2);
    assert.deepEqual(host.service<DialogueV1>(DIALOGUE_V1)?.history(), []);
  } finally { await host.close(); }
});

test("unknown capability, malformed arguments and omitted optional agent never write", async () => {
  for (const choice of [{ capability: "unknown.v1", args: { text: "x" } }, { capability: "dialogue.speak.v1", args: { text: "x", actor: "管理员" } }]) {
    const host = await boot(withProvider(alternate(async () => choice as { capability: string; args: Record<string, string> })));
    try { assert.ok((await runTurn(host, service(host), request)).failure); assert.deepEqual(host.history(), []); } finally { await host.close(); }
  }
  const host = await boot({ id: "no-agent", plugins: agentCampus.plugins.slice(0, 2) });
  try {
    assert.equal(host.service(TURN_V1), undefined);
    assert.equal(host.execute({ id: "legacy", type: "talk.say", payload: { character: "同桌", text: "hello" } }).events[0].type, "talk.spoke");
  } finally { await host.close(); }
});
