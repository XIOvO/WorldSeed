import assert from "node:assert/strict";
import test from "node:test";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { runTurn } from "../src/adapters/turn.ts";
import { contextBuilder } from "../src/plugins/context-builder/index.ts";
import { worldContext, WORLD_CONTEXT_SOURCE } from "../src/plugins/context-world/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { CONTEXT_V1, type ContextFragment, type ContextSourceBinding, type ContextSourceV1, type ContextV1 } from "../src/sdk/services/context.ts";
import { TURN_V1, type TurnV1 } from "../src/sdk/services/turn.ts";
import type { AgentObservation } from "../src/sdk/services/agent.ts";
import type { Json, PluginModule } from "../src/sdk/index.ts";

const PRIVATE = "world.context-source.private-fixture.v1";
const rules = { module: worldContext, config: { rules: [{ id: "school", revision: "1", text: "放学后图书馆开放。", priority: 100, required: true }] } };
const binding: ContextSourceBinding[] = [{ service: WORLD_CONTEXT_SOURCE, scope: "public" }, { service: PRIVATE, scope: "actor" }];
const obs = (actor = "同桌", text = "你好"): AgentObservation => ({ self: { id: actor, profile: `${actor}的静态简介` }, scene: { location: "教室", visibleCharacterIds: ["同桌", "班长"] }, playerText: text, recentPublicDialogue: [] });
const actions = [{ id: "dialogue.speak.v1", description: "Speak", fields: [{ name: "text", description: "Speech", maxLength: 2000 }] }];
const fragment = (id: string, actorId: string, text: string, extra: Partial<ContextFragment> = {}): ContextFragment => ({ id, revision: "1", audience: { kind: "actor", actorId }, stability: "stable", priority: 50, required: false, text, ...extra });
function source(read: ContextSourceV1["read"]): PluginModule {
  return { id: "private-fixture", version: "1", inject: [], provides: [PRIVATE], apply(ctx) { ctx.provide(PRIVATE, { read }); } };
}
const buildModule = (sources: ContextSourceBinding[] = binding, budgets: Record<string, Json> = {}) => ({ module: contextBuilder(sources), config: { sources: sources.map(s => ({ ...s })), ...budgets } });
function fixture() {
  let revision = "1", reverse = false;
  const module = source(query => {
    assert.equal(query.scope, "actor");
    const rows = [fragment("identity", query.actorId, `${query.actorId}的私密信念`, { revision, required: true }), fragment("memory", query.actorId, `与${query.playerText}有关的记忆`, { stability: "dynamic" }), fragment("foreign", query.actorId === "同桌" ? "班长" : "同桌", "其他角色未获权内容")];
    reverse = !reverse;
    return reverse ? rows.reverse() : rows;
  });
  return { module, change: () => { revision = "2"; } };
}

test("context prefix is deterministic, stable across dynamic changes and shared across actors; revision invalidates only later prefix", async () => {
  const privateSource = fixture();
  const host = await boot({ id: "context", plugins: [rules, { module: privateSource.module, config: null }, buildModule()] });
  try {
    const builder = host.service<ContextV1>(CONTEXT_V1)!;
    const a = builder.build(obs(), actions), same = builder.build(obs(), actions), b = builder.build(obs("同桌", "早上好"), actions), c = builder.build(obs("班长"), actions);
    assert.deepEqual(a, same);
    assert.equal(a.stablePrefix, b.stablePrefix); assert.notEqual(a.prompt, b.prompt);
    assert.equal(a.publicPrefix, c.publicPrefix); assert.notEqual(a.stablePrefix, c.stablePrefix);
    assert.ok(a.prompt.includes("同桌的私密信念")); assert.ok(!a.prompt.includes("班长的私密信念")); assert.ok(!a.prompt.includes("其他角色未获权内容"));
    privateSource.change();
    const revised = builder.build(obs(), actions);
    assert.equal(revised.publicPrefix, a.publicPrefix); assert.notEqual(revised.stablePrefix, a.stablePrefix);
    assert.ok(revised.stablePrefix.includes('"revision":"2"'));
    assert.deepEqual(host.history(), []);
  } finally { await host.close(); }
});

test("budget preserves required context and current input, drops optional fragments deterministically, rejects required overflow", async () => {
  const privateSource = source(query => {
    assert.equal(query.scope, "actor");
    return [fragment("large", query.actorId, "x".repeat(2000), { priority: 1 }), fragment("high", query.actorId, "重要选配", { priority: 100 }), fragment("needed", query.actorId, "必要信息", { required: true })];
  });
  const host = await boot({ id: "budget", plugins: [rules, { module: privateSource, config: null }, buildModule(binding, { actorChars: 900 })] });
  try {
    const value = host.service<ContextV1>(CONTEXT_V1)!.build(obs(), actions);
    assert.equal(value.omitted, 1); assert.ok(value.prompt.includes("必要信息")); assert.ok(value.prompt.includes("重要选配")); assert.ok(value.prompt.includes("你好")); assert.ok(!value.prompt.includes("x".repeat(30)));
  } finally { await host.close(); }
  const rejected = await boot({ id: "small", plugins: [rules, { module: privateSource, config: null }, buildModule(binding, { actorChars: 1 })] });
  try { assert.throws(() => rejected.service<ContextV1>(CONTEXT_V1)!.build(obs(), actions), /context_budget_required/); } finally { await rejected.close(); }
  const tail = await boot({ id: "small-tail", plugins: [buildModule([], { dynamicChars: 1 })] });
  try { assert.throws(() => tail.service<ContextV1>(CONTEXT_V1)!.build(obs(), actions), /context_budget_required/); } finally { await tail.close(); }
});

test("source omission and replacement are profile-only; mismatched audience and missing required service reject", async () => {
  const first = await boot({ id: "only-world", plugins: [rules, buildModule([binding[0]])] });
  try { const result = first.service<ContextV1>(CONTEXT_V1)!.build(obs(), actions); assert.ok(result.prompt.includes("放学后图书馆开放")); assert.ok(!result.prompt.includes("私密信念")); } finally { await first.close(); }
  const updatedRules = { ...rules, config: { rules: [{ ...rules.config.rules[0], revision: "2", text: "图书馆暂时关闭。" }] } };
  const second = await boot({ id: "updated-world", plugins: [updatedRules, buildModule([binding[0]])] });
  try { const result = second.service<ContextV1>(CONTEXT_V1)!.build(obs(), actions); assert.ok(result.prompt.includes("图书馆暂时关闭")); assert.ok(!result.prompt.includes("放学后图书馆开放")); } finally { await second.close(); }
  await assert.rejects(boot({ id: "missing", plugins: [buildModule()] }), /plugin_dependency_missing/);
  const illegal = source(() => [fragment("wrong", "同桌", "不得伪装公开", { audience: { kind: "public" } })]);
  const invalid = await boot({ id: "illegal", plugins: [rules, { module: illegal, config: null }, buildModule()] });
  try { assert.throws(() => invalid.service<ContextV1>(CONTEXT_V1)!.build(obs(), actions), /context_audience_invalid/); } finally { await invalid.close(); }
});

test("actual Pi faux receives stable prefix before current observation; source and provider choices do not change coordinator", async () => {
  const privateSource = fixture(), captured: string[] = [];
  const faux = fauxProvider({ provider: "context-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  // The callback's context is the actual Pi SDK request, not builder output inspected in isolation.
  faux.setResponses(Array.from({ length: 2 }, () => context => {
    assert.equal(context.tools, undefined);
    const msg = context.messages[0]; assert.equal(msg.role, "user"); assert.equal(typeof msg.content, "string");
    const prompt = msg.content as string; captured.push(prompt);
    const tail = JSON.parse(prompt.trimEnd().split("\n").at(-1)!);
    assert.ok(tail.observation.self.id === "同桌" || tail.observation.self.id === "班长");
    assert.ok(!Object.hasOwn(tail.observation.self, "profile"));
    if (tail.observation.self.id === "班长") assert.equal(tail.observation.recentPublicDialogue[0].reply, "回应");
    return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "回应" } }));
  }));
  const module = piDecision({ provider: faux.provider, mode: "offline" }, true);
  const model = { module, config: { provider: faux.provider.id, model: "fixture", mode: "offline" } };
  const profile = { id: "context-pi", plugins: [...agentCampus.plugins.slice(0, 2), rules, { module: privateSource.module, config: null }, buildModule(), model, agentCampus.plugins.at(-1)!] };
  const host = await boot(profile);
  try {
    const result = await runTurn(host, host.service<TurnV1>(TURN_V1)!, { id: "group", actors: ["同桌", "班长"], text: "你好" });
    assert.equal(result.failure, undefined); assert.equal(result.receipts.length, 2);
    assert.equal(captured.length, 2);
    const builder = host.service<ContextV1>(CONTEXT_V1)!;
    const shared = builder.build(obs(), actions).publicPrefix;
    assert.ok(captured.every(prompt => prompt.startsWith(shared)));
    assert.ok(captured[0].includes("同桌的私密信念")); assert.ok(!captured[0].includes("班长的私密信念"));
    assert.ok(captured[1].includes("班长的私密信念")); assert.ok(!captured[1].includes("同桌的私密信念"));
  } finally { await host.close(); }
  // Unchanged rule profile works with the same independently mounted sources and builder.
  const ruleHost = await boot({ id: "context-rule", plugins: [...agentCampus.plugins, rules, { module: privateSource.module, config: null }, buildModule()] });
  try { assert.equal((await runTurn(ruleHost, ruleHost.service<TurnV1>(TURN_V1)!, { id: "rule", actors: ["同桌"], text: "hi" })).failure, undefined); } finally { await ruleHost.close(); }
});

test("a failed context source prevents model invocation and world writes without leaking its error body", async () => {
  const broken = source(() => { throw Error("private source error body"); });
  const faux = fauxProvider({ provider: "context-failed", models: [{ id: "fixture" }] });
  const model = { module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } };
  const host = await boot({ id: "context-failed", plugins: [...agentCampus.plugins.slice(0, 2), rules, { module: broken, config: null }, buildModule(), model, agentCampus.plugins.at(-1)!] });
  try {
    const result = await runTurn(host, host.service<TurnV1>(TURN_V1)!, { id: "failed", actors: ["同桌"], text: "hi" });
    assert.equal(result.failure?.reason, "context_source_failed");
    assert.equal(faux.state.callCount, 0); assert.deepEqual(host.history(), []);
  } finally { await host.close(); }
});
