import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { boot } from "../src/host/boot.ts";
import type { WorldProfile } from "../src/sdk/index.ts";
import { ModelError } from "../src/sdk/services/model-error.ts";
import { DECISION_PROVIDER_V1, DECISION_USAGE_V1, type DecisionUsageV1, type GuardedDecisionV1 } from "../src/sdk/services/decision-gateway.ts";
import { TYPED_DECISION_V1, type TypedDecisionRequest, type TypedDecisionV1 } from "../src/sdk/services/typed-decision.ts";
import { RECALL_SCORER_V1 } from "../src/sdk/services/context-order.ts";
import { sharedDecisions, type Limits } from "../src/adapters/decision-gateway.ts";
import { withJevDecisions } from "../src/adapters/rerank-world.ts";
import { globalJevTariff, reserve } from "../src/adapters/jev-pricing.ts";
import type { TaskPolicy } from "../src/plugins/decision-gateway/index.ts";
import { playerActionInterpreter } from "../src/plugins/player-action-interpreter/index.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { demo } from "../src/jev-recall-demo.ts";

type Evaluate = TypedDecisionV1["evaluate"];
const request = (state = "private"): TypedDecisionRequest =>
  ({ state, questions: { ok: { type: "boolean", instructions: "Does this apply?" } } });
const answer = (inputTokens = 10) => ({ model: "demo", answers: { ok: { type: "boolean" as const, probability: 1 } },
  usage: { inputTokens, outputTokens: 2 } });
const provider = (evaluate: Evaluate, id = "provider-a", version = "1.0.0"): WorldProfile["plugins"][number] => ({
  module: { id, version, provides: [DECISION_PROVIDER_V1], inject: [], apply(ctx) { ctx.provide(DECISION_PROVIDER_V1, { evaluate }); } },
  config: null,
});
const low: TaskPolicy = { task: "memory.rerank", service: RECALL_SCORER_V1, priority: 20, timeoutMs: 2000, allow: () => true };
const high: TaskPolicy = { task: "player.intent", service: TYPED_DECISION_V1, priority: 90, timeoutMs: 2000, allow: () => true };
const pricing = { id: "fixture", reserveNanoUsd: 100, estimate: (n: number) => n };
const make = async (evaluate: Evaluate, limits: Limits = {}, tasks = [low, high]) => {
  const plugins = sharedDecisions(provider(evaluate), tasks, pricing, { concurrency: 1, ...limits });
  const host = await boot({ id: "gateway", plugins });
  return { host, snapshot: () => host.service<DecisionUsageV1>(DECISION_USAGE_V1)!.snapshot(),
    memory: host.service<GuardedDecisionV1>(RECALL_SCORER_V1)!, intent: host.service<TypedDecisionV1>(TYPED_DECISION_V1)! };
};
function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
}
const never: Evaluate = async () => new Promise<never>(() => {});

test("shared demo uses the actual interpreter, cross-day memory and Pi, with two distinct named calls", async () => {
  const result = await demo(undefined, true);
  assert.equal(result.intent, "dialogue");
  assert.equal(result.status, "ranked");
  assert.match(result.rows[0].content, /登记表/);
  assert.equal(result.usage.total.succeeded, 2);
  assert.equal(result.usage.tasks[low.task].dispatched, 1);
  assert.equal(result.usage.tasks[high.task].dispatched, 1);
  assert.doesNotMatch(JSON.stringify(result.usage), /管理员|读书会|同桌|apiKey/);
  const stopped = await demo({ supplier: "typesafe", apiKey: "fake", transport: async () => new Response(null, { status: 401 }) }, true);
  assert.equal(stopped.intent, "unavailable");
  assert.equal(stopped.usage.total.dispatched, 1);
  assert.equal(stopped.usage.tasks[low.task].dispatched, 0);
  assert.equal(stopped.usage.blocked, "auth");
});

test("one provider with priority, bounded backlog, cloned input and isolated read-only usage", async () => {
  const gate = barrier(), seen: unknown[] = [];
  const { host, memory, intent, snapshot } = await make(async r => {
    seen.push(r.state);
    await gate.promise;
    return answer();
  }, { maxQueued: 2 });
  try {
    const original = request("later");
    const calls = [memory.evaluate(request("first")), memory.evaluate(original), intent.evaluate(request("priority"))];
    original.state = "mutated";
    assert.equal(snapshot().waiting, 2);
    assert.equal(snapshot().total.pendingNanoUsd, 100);
    await assert.rejects(intent.evaluate(request()), /decision_capacity/);
    gate.resolve();
    await Promise.all(calls);
    assert.deepEqual(seen, ["first", "priority", "later"]);
    const stats = snapshot();
    assert.equal(stats.total.estimatedNanoUsd, 30);
    assert.equal(stats.total.outputTokens, 6);
    assert.equal(stats.tasks[high.task].rejected, 1);
    stats.tasks[high.task].dispatched = 999;
    assert.equal(snapshot().tasks[high.task].dispatched, 1);
    assert.equal(host.history().length, 0);
  } finally { await host.close(); }
});

test("budget reserved atomically, refund after settlement, task and session caps independent", async () => {
  const gate = barrier();
  const { host, memory, intent, snapshot } = await make(async () => { await gate.promise; return answer(); },
    { concurrency: 3, maxCalls: 2, budgetNanoUsd: 110 }, [{ ...low, maxCalls: 1 }, high]);
  try {
    const one = memory.evaluate(request());
    await assert.rejects(intent.evaluate(request()), /decision_budget/);
    gate.resolve(); await one;
    assert.equal(snapshot().remainingNanoUsd, 100);
    await assert.rejects(memory.evaluate(request()), /decision_limit/);
    await intent.evaluate(request());
    await assert.rejects(intent.evaluate(request()), /decision_limit/);
    assert.equal(snapshot().total.dispatched, 2);
    assert.equal(snapshot().total.estimatedNanoUsd, 20);
    assert.equal(snapshot().remainingNanoUsd, 90);
  } finally { await host.close(); }
});

test("missing usage or a malformed answer keeps uncertain debit and errors contain no payload", async () => {
  let calls = 0;
  const { host, memory, intent, snapshot } = await make(async () => {
    calls++;
    if (calls === 1) return { ...answer(), usage: undefined };
    if (calls === 2) return { ...answer(), answers: {} };
    throw Error("PRIVATE KEY");
  }, { budgetNanoUsd: 300 }, [{ ...low, budgetNanoUsd: 100 }, high]);
  try {
    await memory.evaluate(request());
    await assert.rejects(memory.evaluate(request()), /decision_budget/);
    await assert.rejects(intent.evaluate(request()), /typed_decision_response_invalid/);
    await assert.rejects(intent.evaluate(request()), /^ModelError: decision_unavailable$/);
    await assert.rejects(intent.evaluate(request()), /decision_budget/);
    assert.equal(snapshot().total.uncertainNanoUsd, 300);
    assert.equal(snapshot().total.pendingNanoUsd, 0);
    assert.doesNotMatch(JSON.stringify(snapshot()), /PRIVATE|private/);
  } finally { await host.close(); }
});

test("revoke before dispatch prevents export, revoke before return suppresses a billed answer", async () => {
  const gate = barrier(), seen: unknown[] = [];
  let allowed = true;
  const { host, memory, intent, snapshot } = await make(async r => {
    seen.push(r.state); await gate.promise; return answer();
  }, {}, [{ ...low, requireCurrent: true }, { ...high, allow: () => allowed }]);
  try {
    await assert.rejects(memory.evaluate(request()), /decision_denied/);
    const one = assert.rejects(intent.evaluate(request("sent")), /decision_denied/);
    const two = assert.rejects(memory.evaluate(request("queued"), undefined, () => allowed), /decision_denied/);
    allowed = false;
    gate.resolve(); await Promise.all([one, two]);
    assert.deepEqual(seen, ["sent"]);
    assert.equal(snapshot().total.estimatedNanoUsd, 10);
    assert.equal(snapshot().total.uncertainNanoUsd, 0);
    assert.equal(snapshot().total.dispatched, 1);
  } finally { await host.close(); }
});

test("queue wait counts toward deadline, abort while running frees slot, no charges on queued timeout", async () => {
  const { host, memory, intent, snapshot } = await make(never, {}, [low, { ...high, timeoutMs: 35 }]);
  try {
    const controller = new AbortController();
    const pending = assert.rejects(memory.evaluate(request(), controller.signal), /typed_decision_cancelled/);
    await assert.rejects(intent.evaluate(request()), /typed_decision_timeout/);
    assert.equal(snapshot().tasks[high.task].dispatched, 0);
    controller.abort("PRIVATE CANCEL");
    await pending;
    await assert.rejects(intent.evaluate(request()), /typed_decision_timeout/);
    assert.equal(snapshot().total.uncertainNanoUsd, 200);
    assert.equal(snapshot().total.timedOut, 2);
    assert.equal(snapshot().total.cancelled, 1);
  } finally { await host.close(); }
});

test("unmount cancels active and queued tasks even if the provider ignores cancellation", async () => {
  const { host, memory, intent } = await make(never);
  const one = assert.rejects(memory.evaluate(request()), /typed_decision_cancelled/);
  const two = assert.rejects(intent.evaluate(request()), /typed_decision_cancelled/);
  await host.close();
  await Promise.all([one, two]);
  await assert.rejects(memory.evaluate(request()), /typed_decision_cancelled/);
});

test("provider rate limit pauses both tasks without retry and resets, quota locks the session", async () => {
  const gate = barrier();
  let calls = 0;
  const { host, memory, intent, snapshot } = await make(async () => {
    await gate.promise;
    throw new ModelError(++calls === 1 ? "model_rate_limited" : "model_quota_exhausted", false);
  }, { cooldownMs: 50 });
  try {
    const first = assert.rejects(memory.evaluate(request()), /model_rate_limited/);
    const next = assert.rejects(intent.evaluate(request()), /decision_blocked/);
    gate.resolve(); await Promise.all([first, next]);
    assert.equal(calls, 1);
    assert.equal(snapshot().blocked, "cooldown");
    await new Promise(resolve => setTimeout(resolve, 70));
    await assert.rejects(intent.evaluate(request()), /model_quota_exhausted/);
    assert.equal(snapshot().blocked, "quota");
    await assert.rejects(memory.evaluate(request()), /decision_blocked/);
    assert.equal(calls, 2);
  } finally { await host.close(); }
});

test("RPM limit queues new work, queued caller abort removes it immediately", async () => {
  const { host, memory, intent, snapshot } = await make(async () => answer(), { requestsPerMinute: 1 });
  try {
    await intent.evaluate(request());
    const controller = new AbortController();
    const waiting = assert.rejects(memory.evaluate(request(), controller.signal), /typed_decision_cancelled/);
    await tick();
    assert.equal(snapshot().waiting, 1);
    controller.abort();
    await waiting;
    assert.equal(snapshot().total.dispatched, 1);
    assert.equal(snapshot().waiting, 0);
  } finally { await host.close(); }
});

test("same consumers accept independent providers and minor upgrades, omission works, missing dependency fails", async () => {
  const plugins = sharedDecisions(provider(async () => answer()), [low, high], pricing);
  const [, gateway] = plugins;
  await assert.rejects(boot({ id: "missing", plugins: [gateway] }), /plugin_dependency_missing/);
  const empty = await boot({ id: "omitted", plugins: [] });
  assert.equal(empty.service(DECISION_USAGE_V1), undefined);
  await empty.close();
  for (const [id, version, input] of [["provider-a", "1.0.0", 2], ["provider-b", "1.0.0", 3], ["provider-b", "1.1.0", 4]] as const) {
    const host = await boot({ id: "replaced", plugins: [provider(async () => answer(input), id, version), gateway] });
    try {
      const client = host.service<TypedDecisionV1>(TYPED_DECISION_V1)!;
      await client.evaluate(request());
      assert.equal(host.service<DecisionUsageV1>(DECISION_USAGE_V1)!.snapshot().total.inputTokens, input);
    } finally { await host.close(); }
  }
});

test("late response after a deadline cannot settle a second time or leak stale data", async () => {
  const gate = barrier();
  const { host, memory, snapshot } = await make(async () => {
    await gate.promise; return answer();
  }, {}, [{ ...low, timeoutMs: 30 }]);
  try {
    await assert.rejects(memory.evaluate(request()), /typed_decision_timeout/);
    gate.resolve(); await tick(); await tick();
    assert.equal(snapshot().total.uncertainNanoUsd, 100);
    assert.equal(snapshot().total.pendingNanoUsd, 0);
    assert.equal(snapshot().total.estimatedNanoUsd, 0);
    assert.equal(snapshot().lastErrors[low.task], "typed_decision_timeout");
  } finally { await host.close(); }
});

test("additional named consumer shares accounting, wire contains only authorized inputs", async () => {
  const service = "world.typed-decision.review.v1";
  const consumer = { module: { id: "review", version: "1", inject: [service], provides: [], apply() {} }, config: null };
  const wire: any[] = [];
  const world = withJevDecisions({ id: "review", plugins: [consumer] }, {
    supplier: "typesafe", apiKey: "fixture", transport: async (_, init) => {
      const body = JSON.parse(String(init?.body));
      wire.push(body);
      return Response.json({ model: body.model, answers: { ok: { type: "noul", noul: 0.8 } },
        usage: { input_tokens: 300, output_tokens: 8 } });
    },
  }, { extraTasks: [{ ...low, service, task: "review.check", allow: r => r.state === "permitted" }] });
  const host = await boot(world);
  try {
    const client = host.service<TypedDecisionV1>(service)!;
    await assert.rejects(client.evaluate(request("private")), /decision_denied/);
    await assert.rejects(client.evaluate({ ...request("permitted"), task: "player.intent" } as TypedDecisionRequest),
      /typed_decision_request_invalid/);
    const result = await client.evaluate(request("permitted"));
    assert.deepEqual(result.answers.ok, { type: "boolean", probability: 0.8 });
    assert.equal(wire.length, 1);
    assert.deepEqual(Object.keys(wire[0]).sort(), ["model", "questions", "state"]);
    const usage = host.service<DecisionUsageV1>(DECISION_USAGE_V1)!.snapshot();
    assert.equal(usage.tasks["review.check"].inputTokens, 300);
    assert.ok([6300, 12600].includes(usage.total.estimatedNanoUsd));
    assert.equal(usage.total.rejected, 2);
  } finally { await host.close(); }
});

test("dispatch rechecks a shared cap after a task has waited in the queue", async () => {
  const gate = barrier();
  const { host, memory, intent, snapshot } = await make(async () => {
    await gate.promise; return answer();
  }, { maxCalls: 2 });
  try {
    const first = memory.evaluate(request());
    const denied = assert.rejects(memory.evaluate(request()), /decision_limit/);
    const priority = intent.evaluate(request());
    gate.resolve();
    await Promise.all([first, priority, denied]);
    assert.equal(snapshot().tasks[high.task].dispatched, 1);
    assert.equal(snapshot().tasks[low.task].dispatched, 1);
    assert.equal(snapshot().total.estimatedNanoUsd, 20);
  } finally { await host.close(); }
});

test("explicit opt-in only, protected configuration and promotional cutoff", async () => {
  assert.equal(globalJevTariff.estimate(3, 5, Date.parse("2026-12-31T23:59:59Z")), 63);
  assert.equal(globalJevTariff.estimate(3, 5, Date.parse("2027-01-01T00:00:00Z")), 126);
  assert.equal(reserve, 65536 * 42);
  assert.throws(() => sharedDecisions(provider(never), [low, low], pricing), /config_invalid/);
  assert.throws(() => sharedDecisions(provider(never), [low], pricing, { concurrency: 0 }), /config_invalid/);
  const mock = mockTypedDecision(() => answer());
  const base = { id: "opt-in", plugins: [{ module: mock, config: null }, { module: playerActionInterpreter, config: null }] };
  const binding = { supplier: "typesafe" as const, apiKey: "PRIVATE KEY" };
  assert.throws(() => withJevDecisions(base, binding, { intent: { allow: () => true } }), /profile_invalid/);
  const world = withJevDecisions(base, { ...binding, apiKey: "fake-key", transport: async () => { throw Error("never"); } },
    { intent: { replace: mock, allow: () => false } });
  assert.doesNotMatch(JSON.stringify(world), /fake-key/);
  const h = await boot(world);
  try {
    await assert.rejects(h.service<TypedDecisionV1>(TYPED_DECISION_V1)!.evaluate(request()), /decision_denied/);
    assert.equal(h.service<DecisionUsageV1>(DECISION_USAGE_V1)!.snapshot().total.dispatched, 0);
  } finally { await h.close(); }
});
