import assert from "node:assert/strict";
import test from "node:test";
import { fauxProvider, fauxAssistantMessage, type FauxResponseStep } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { runTurn } from "../src/adapters/turn.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { modelRetry } from "../src/plugins/model-retry/index.ts";
import { MODEL_RETRY_V1, ModelError, classifyModelError, type ModelRetryV1 } from "../src/sdk/services/model-error.ts";
import { DECISION_V1, TURN_V1, type DecisionV1, type TurnV1 } from "../src/sdk/services/turn.ts";

const request = { id: "retry", actors: ["同桌"], text: "你好" };
const success = () => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "好" } }));
const apiError = (status: number, code: string) => fauxAssistantMessage("", { stopReason: "error", errorMessage: `${status}: {"error":{"code":"${code}","message":"PRIVATE DIAGNOSTIC"}}` });
function fixture(steps: FauxResponseStep[], retries = 1, baseDelayMs = 0, timeoutMs = 5000, enable = true) {
  const faux = fauxProvider({ provider: "retry-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses(steps);
  const decision = { module: piDecision({ provider: faux.provider, mode: "offline" }, false, enable), config: { provider: faux.provider.id, model: "fixture", mode: "offline", timeoutMs } };
  return { faux, profile: { id: "retry-world", plugins: [...agentCampus.plugins.slice(0, 2), ...(enable ? [{ module: modelRetry, config: { maxRetries: retries, baseDelayMs } }] : []), decision, agentCampus.plugins.at(-1)!] } };
}
const turn = (host: Awaited<ReturnType<typeof boot>>) => host.service<TurnV1>(TURN_V1)!;

test("model error classification preserves safe supplier codes, distinguishes quota and ambiguous 429, never leaks bodies", () => {
  const cases: [unknown, string | undefined, string, boolean, number | undefined][] = [
    [{ status: 503, message: "private-key" }, undefined, "model_unavailable", true, 503],
    [{ status: 429, error: { code: "insufficient_quota" } }, undefined, "model_quota_exhausted", false, 429],
    [undefined, '429: {"error":{"code":"rate_limit_exceeded"}}', "model_rate_limited", true, 429],
    [undefined, '429: {"error":{"status":"RESOURCE_EXHAUSTED"}}', "model_rate_limited", false, 429],
    [{ statusCode: 401, message: "SECRET" }, undefined, "model_auth_failed", false, 401],
    [{ code: "ECONNRESET" }, undefined, "model_unavailable", true, undefined],
    [{ name: "AbortError" }, undefined, "pi_cancelled", false, undefined],
    [{ status: 400, code: "secret-code", message: "SECRET" }, undefined, "model_request_invalid", false, 400],
    [undefined, "private prompt has 503 tokens", "pi_request_failed", false, undefined],
  ];
  for (const [error, formatted, code, retryable, status] of cases) {
    const actual = classifyModelError(error, formatted);
    assert.equal(actual.code, code); assert.equal(actual.retryable, retryable); assert.equal(actual.httpStatus, status);
    assert.doesNotMatch(JSON.stringify(actual), /SECRET|private|secret-code/);
  }
});

test("actual Pi faux retries transient error once and empty/invalid JSON within a single budget; commits only successful candidate", async () => {
  for (const failure of [apiError(503, "service_unavailable"), apiError(429, "rate_limit_exceeded"), fauxAssistantMessage(""), fauxAssistantMessage("not JSON")]) {
    const { faux, profile } = fixture([failure, success()]);
    const host = await boot(profile);
    try {
      const result = await runTurn(host, turn(host), request);
      assert.equal(result.failure, undefined); assert.equal(faux.state.callCount, 2); assert.equal(host.history().length, 1);
      assert.equal((await runTurn(host, turn(host), request)).receipts.length, 1); assert.equal(faux.state.callCount, 2);
    } finally { await host.close(); }
  }
});

test("quota, authentication, ambiguous rate limit, invalid domain action and exhausted retries do not commit", async () => {
  for (const [steps, code, calls] of [
    [[apiError(429, "quota_exceeded"), success()], "model_quota_exhausted", 1],
    [[apiError(401, "authentication"), success()], "model_auth_failed", 1],
    [[apiError(429, "resource_exhausted"), success()], "model_rate_limited", 1],
    [[fauxAssistantMessage(JSON.stringify({ capability: "unknown.v1", args: {} })), success()], "action_unavailable", 1],
    [[apiError(503, "service_unavailable"), apiError(503, "service_unavailable"), success()], "model_unavailable", 2],
  ] as const) {
    const { faux, profile } = fixture([...steps]);
    const host = await boot(profile);
    try {
      const result = await runTurn(host, turn(host), request);
      assert.equal(result.failure?.reason, code); assert.equal(faux.state.callCount, calls); assert.deepEqual(host.history(), []);
    } finally { await host.close(); }
  }
});

test("retry service cancels during backoff and Pi total deadline prevents a second request", async () => {
  const host = await boot({ id: "retry-only", plugins: [{ module: modelRetry, config: { maxRetries: 2, baseDelayMs: 1000 } }] });
  try {
    let calls = 0;
    const controller = new AbortController();
    const pending = host.service<ModelRetryV1>(MODEL_RETRY_V1)!.run(async () => { calls++; throw new ModelError("model_unavailable", true); }, controller.signal);
    await Promise.resolve(); controller.abort();
    await assert.rejects(pending, /pi_cancelled/); assert.equal(calls, 1);
  } finally { await host.close(); }
  const { faux, profile } = fixture([apiError(503, "service_unavailable"), success()], 2, 1000, 80);
  const game = await boot(profile);
  try { assert.equal((await runTurn(game, turn(game), request)).failure?.reason, "pi_timeout"); assert.equal(faux.state.callCount, 1); assert.deepEqual(game.history(), []); }
  finally { await game.close(); }
});

test("legacy Pi composition keeps automatic retry disabled but exposes normalized code; new composition requires declared service", async () => {
  const { faux, profile } = fixture([apiError(503, "service_unavailable"), success()], 1, 0, 5000, false);
  const host = await boot(profile);
  try { assert.equal((await runTurn(host, turn(host), request)).failure?.reason, "model_unavailable"); assert.equal(faux.state.callCount, 1); assert.deepEqual(host.history(), []); }
  finally { await host.close(); }
  const enabled = fixture([]).profile;
  await assert.rejects(boot({ ...enabled, plugins: enabled.plugins.filter(p => p.module.id !== modelRetry.id) }), /plugin_dependency_missing/);
});
