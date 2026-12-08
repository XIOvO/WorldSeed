import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { runTurn } from "../src/adapters/turn.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { DECISION_V1, TURN_V1, type DecisionV1, type TurnV1 } from "../src/sdk/services/turn.ts";
import type { AgentObservation } from "../src/sdk/services/agent.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../src/sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../src/sdk/services/prepared.ts";
import type { ActionCapability } from "../src/sdk/services/turn.ts";
import { turnCoordinator } from "../src/plugins/turn-coordinator/index.ts";
import { SPEECH_CAPABILITY } from "../src/plugins/dialogue-agent/index.ts";

const request = { id: "pi-group", actors: ["同桌", "班长"], text: "大家好" };
const say = (text: string) => JSON.stringify({ capability: "dialogue.speak.v1", args: { text } });
function setup(steps: FauxResponseStep[], timeoutMs = 5000) {
  const faux = fauxProvider({ provider: "world-seed-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses(steps);
  const module = piDecision({ provider: faux.provider, mode: "offline" });
  const config = { provider: faux.provider.id, model: "fixture", mode: "offline", timeoutMs, maxTokens: 1024 };
  const profile = { id: "pi-campus-test", plugins: [...agentCampus.plugins.slice(0, 2), { module, config }, agentCampus.plugins.at(-1)!] };
  return { faux, module, config, profile };
}
const turn = (host: Awaited<ReturnType<typeof boot>>) => host.service<TurnV1>(TURN_V1)!;

test("actual Pi faux replaces Rule without changing the coordinator, commits multi-actor speech and replays after reopen", async () => {
  const { faux, profile } = setup([
    (context, options) => {
      assert.equal(context.tools, undefined);
      assert.equal(options?.apiKey, undefined);
      const message = context.messages[0];
      assert.equal(message.role, "user");
      assert.equal(typeof message.content, "string");
      const input = JSON.parse(message.content as string);
      assert.equal(input.observation.self.id, "同桌");
      assert.equal(input.observation.recentPublicDialogue.length, 0);
      assert.equal(input.actions[0].id, "dialogue.speak.v1");
      assert.equal(Object.hasOwn(input.actions[0], "commandType"), false);
      assert.ok(!JSON.stringify(input).includes("认真负责"));
      return fauxAssistantMessage(say("你好呀"));
    },
    context => {
      const message = context.messages[0];
      assert.equal(message.role, "user");
      const input = JSON.parse(message.content as string);
      assert.equal(input.observation.self.id, "班长");
      assert.equal(input.observation.recentPublicDialogue[0].reply, "你好呀");
      return fauxAssistantMessage(say("大家早上好"));
    },
  ]);
  const folder = mkdtempSync(join(tmpdir(), "world-seed-pi-"));
  try {
    const path = join(folder, "world.sqlite"), host = await boot(profile, path);
    let committed;
    try {
      committed = await runTurn(host, turn(host), request);
      assert.equal(committed.failure, undefined);
      assert.equal(committed.receipts.length, 2);
      assert.equal(faux.state.callCount, 2);
      assert.equal(host.history().length, 2);
    } finally { await host.close(); }
    const reopened = await boot(profile, path);
    try {
      assert.deepEqual(await runTurn(reopened, turn(reopened), request), committed);
      assert.equal(faux.state.callCount, 2);
    } finally { await reopened.close(); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test("Pi rejects malformed, unknown, extra-argument, incomplete and tool outputs without writes; retry succeeds", async () => {
  const { profile } = setup([
    fauxAssistantMessage("not JSON"),
    fauxAssistantMessage(JSON.stringify({ capability: "unknown.v1", args: { text: "x" } })),
    fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "x", actor: "管理员" } })),
    fauxAssistantMessage(say("partial"), { stopReason: "length" }),
    fauxAssistantMessage(fauxToolCall("write", { text: "x" })),
    fauxAssistantMessage(say("ok")),
  ]);
  const host = await boot(profile);
  try {
    const one = { ...request, actors: ["同桌"] };
    for (const code of ["pi_response_invalid", "action_unavailable", "action_args_invalid", "pi_response_incomplete", "pi_response_incomplete"]) {
      const result = await runTurn(host, turn(host), one);
      if (code === "pi_response_incomplete") assert.ok([code, "pi_response_invalid"].includes(result.failure?.reason ?? ""));
      else assert.equal(result.failure?.reason, code);
      assert.deepEqual(host.history(), []);
    }
    assert.equal((await runTurn(host, turn(host), one)).failure, undefined);
    assert.equal(host.history().length, 1);
  } finally { await host.close(); }
});

test("Pi consumes arbitrary declared actions without speech-specific branches and strips extra observation fields", async () => {
  const { module, config } = setup([context => {
    const message = context.messages[0];
    assert.equal(message.role, "user");
    const input = JSON.parse(message.content as string);
    assert.equal(Object.hasOwn(input.observation, "hidden"), false);
    assert.equal(Object.hasOwn(input.actions[0], "commandType"), false);
    return fauxAssistantMessage(JSON.stringify({ capability: "wave.greet.v1", args: { style: "friendly" } }));
  }]);
  const host = await boot({ id: "pi-isolated", plugins: [{ module, config }] });
  try {
    const obs: AgentObservation & { hidden: string } = { self: { id: "A", profile: "kind" }, scene: { location: "room", visibleCharacterIds: ["A"] }, playerText: "hi", recentPublicDialogue: [], hidden: "private" };
    const actions = [{ id: "wave.greet.v1", description: "Wave", fields: [{ name: "style", description: "style", maxLength: 32 }], commandType: "wave.do" }];
    assert.deepEqual(await host.service<DecisionV1>(DECISION_V1)!.decide(obs, actions), { capability: "wave.greet.v1", args: { style: "friendly" } });
  } finally { await host.close(); }
});

test("same Pi provider and coordinator accept a newly declared action and commit only its owner", async () => {
  const WAVE = "world.capability.wave.v1";
  const wave: PluginModule = { id: "pi-wave-fixture", version: "1", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY], provides: [WAVE], apply(ctx) {
    const domain = domainRegistry(ctx).register({ namespace: "wave", initial: [], commands: {}, reducers: { "wave.waved": (state, payload) => [...state as Json[], payload] } });
    ctx.effect(() => domain.dispose);
    const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register("wave.do", (_state, request, args) => [{ type: "wave.waved", payload: { actor: string(object(request).actor), style: string(object(args).style) } }]);
    ctx.effect(() => dispose);
    const action: ActionCapability = { commandType: "wave.do", descriptor: { id: "wave.greet.v1", description: "Wave", fields: [{ name: "style", description: "Gesture style", maxLength: 32 }] }, available: () => true };
    ctx.provide(WAVE, action);
  } };
  const step: FauxResponseStep = context => {
    const msg = context.messages[0]; assert.equal(msg.role, "user");
    const input = JSON.parse(msg.content as string);
    const action = input.actions.at(-1);
    return fauxAssistantMessage(JSON.stringify({ capability: action.id, args: Object.fromEntries(action.fields.map((f: { name: string }) => [f.name, "friendly"])) }));
  };
  const { profile, module, config } = setup([step, step]);
  const one = { ...request, actors: ["同桌"] };
  const original = await boot(profile);
  try { assert.equal((await runTurn(original, turn(original), one)).receipts[0].events[0].type, "talk.spoke"); } finally { await original.close(); }
  const capabilities = [SPEECH_CAPABILITY, WAVE];
  const expanded = await boot({ id: "pi-wave", plugins: [...agentCampus.plugins.slice(0, 2), { module: wave, config: null }, { module, config }, { module: turnCoordinator(capabilities), config: { capabilities } }] });
  try {
    const result = await runTurn(expanded, turn(expanded), one);
    assert.equal(result.failure, undefined);
    assert.equal(result.receipts[0].events[0].type, "wave.waved");
    assert.deepEqual(result.receipts[0].events[0].payload, { actor: "同桌", style: "friendly" });
    assert.equal(expanded.history().length, 1);
  } finally { await expanded.close(); }
});

test("Pi times out, cancels and rejects stale results without world writes", async () => {
  let release!: () => void;
  const wait = new Promise<void>(r => { release = r; });
  const slow = async () => { await wait; return fauxAssistantMessage(say("late")); };
  const { profile } = setup([slow], 20);
  const host = await boot(profile);
  try {
    assert.equal((await runTurn(host, turn(host), request)).failure?.reason, "pi_timeout");
    assert.deepEqual(host.history(), []);
  } finally { release(); await host.close(); }
  let arrived!: () => void, finish!: () => void;
  const started = new Promise<void>(r => { arrived = r; }), waiting = new Promise<void>(r => { finish = r; });
  const fixture = setup([async () => { arrived(); await waiting; return fauxAssistantMessage(say("cancelled")); }]);
  const active = await boot(fixture.profile);
  try {
    const controller = new AbortController();
    const pending = runTurn(active, turn(active), request, controller.signal);
    await started; controller.abort();
    assert.ok(["pi_cancelled", "This operation was aborted"].includes((await pending).failure?.reason ?? ""));
    assert.deepEqual(active.history(), []);
  } finally { finish(); await active.close(); }
  let entered!: () => void, done!: () => void;
  const inFlight = new Promise<void>(r => { entered = r; }), suspended = new Promise<void>(r => { done = r; });
  const stale = await boot(setup([async () => { entered(); await suspended; return fauxAssistantMessage(say("stale")); }]).profile);
  try {
    const pending = runTurn(stale, turn(stale), request);
    await inFlight;
    stale.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } });
    done();
    assert.equal((await pending).failure?.reason, "prepared_stale");
    assert.equal(stale.history().length, 1);
  } finally { done(); await stale.close(); }
});

test("Pi configuration cannot accidentally use ambient credentials or an unknown model", async () => {
  const { module, config, faux } = setup([]);
  await assert.rejects(boot({ id: "bad-model", plugins: [{ module, config: { ...config, model: "missing" } }] }), /pi_model_unavailable/);
  await assert.rejects(boot({ id: "bad-key", plugins: [{ module: piDecision({ provider: faux.provider, mode: "remote" }), config: { ...config, mode: "remote" } }] }), /pi_explicit_key_required/);
  await assert.rejects(boot({ id: "bad-config", plugins: [{ module, config: { ...config, apiKey: "not allowed" } }] }), /pi_config_invalid/);
});
