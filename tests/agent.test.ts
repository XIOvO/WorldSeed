import assert from "node:assert/strict";
import test from "node:test";
import { boot } from "../src/host/boot.ts";
import { campus } from "../src/worlds/profiles.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { AGENT_V1, normalizeAgentObservation, normalizeAgentCandidate, type AgentObservation, type AgentV1 } from "../src/sdk/services/agent.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import { ruleAgent } from "../src/plugins/agent-rule/index.ts";

const observation: AgentObservation = { self: { id: "同桌", profile: "喜欢读书" }, scene: { location: "教室", visibleCharacterIds: ["同桌"] }, playerText: "你好", recentPublicDialogue: [] };

test("Agent V1 providers are replaceable without consumer or existing dialogue implementation changes", async () => {
  const consumer: PluginModule = { id: "agent-consumer-fixture", version: "1.0.0", inject: [AGENT_V1], provides: ["fixture.agent-consumer.v1"], apply(ctx) {
    const provider = ctx.get(AGENT_V1) as AgentV1;
    ctx.provide("fixture.agent-consumer.v1", { decide: (input: AgentObservation) => provider.decide(input) });
  } };
  const alternative: PluginModule = { id: "agent-fixture-alternate", version: "2.0.0", inject: [], provides: [AGENT_V1], apply(ctx) {
    const provider: AgentV1 = { async decide(input) { return { kind: "speak", text: `收到：${input.playerText}` }; } };
    ctx.provide(AGENT_V1, provider);
  } };
  for (const [module, expected] of [[ruleAgent, "一起读书吧。"], [alternative, "收到：你好"]] as const) {
    const game = await boot({ id: "agent-fixture", plugins: [...campus.plugins, { module, config: { replies: { "同桌": "一起读书吧。" } } }, { module: consumer, config: null }] });
    try {
      const provider = game.service<AgentV1>("fixture.agent-consumer.v1")!;
      assert.deepEqual(await provider.decide(observation), { kind: "speak", text: expected });
      assert.deepEqual(game.history(), []); // a candidate is not a fact
      assert.equal(game.service<LocationV1>(LOCATION_V1)?.current(), "教室");
    } finally { await game.close(); }
  }
  await assert.rejects(boot({ id: "missing-agent", plugins: [{ module: consumer, config: null }] }), /plugin_dependency_missing/);
});

test("Agent boundary keeps only bounded permitted shapes, never extra private fields or write candidates", () => {
  const input = { ...observation, hidden: "private", self: { ...observation.self, secret: "private" }, scene: { ...observation.scene, database: "private" } };
  assert.deepEqual(normalizeAgentObservation(input), observation);
  assert.throws(() => normalizeAgentObservation({ ...observation, playerText: "x".repeat(4001) }), /agent_observation_invalid/);
  const candidate = { kind: "speak", text: "hi", statePatch: { secret: true } };
  assert.deepEqual(normalizeAgentCandidate(candidate), { kind: "speak", text: "hi" });
  assert.throws(() => normalizeAgentCandidate({ kind: "write", text: "hi" }), /agent_candidate_invalid/);
  assert.throws(() => normalizeAgentCandidate({ kind: "speak", text: "x".repeat(2001) }), /agent_candidate_invalid/);
});

test("Rule provider is no-model, rejects unavailable characters and aborted requests, returns only speech", async () => {
  const game = await boot({ id: "rule-fixture", plugins: [{ module: ruleAgent, config: { replies: { "同桌": "你好。" } } }] });
  try {
    const provider = game.service<AgentV1>(AGENT_V1)!;
    const before = structuredClone(observation);
    assert.deepEqual(await provider.decide(observation), { kind: "speak", text: "你好。" });
    assert.deepEqual(observation, before);
    await assert.rejects(provider.decide({ ...observation, scene: { location: "教室", visibleCharacterIds: [] } }), /agent_observation_invalid/);
    await assert.rejects(provider.decide({ ...observation, self: { id: "陌生人", profile: "" }, scene: { location: "教室", visibleCharacterIds: ["陌生人"] } }), /agent_character_unavailable/);
    await assert.rejects(provider.decide(observation, AbortSignal.abort(new Error("cancelled"))), /cancelled/);
    assert.deepEqual(game.history(), []);
  } finally { await game.close(); }
});
