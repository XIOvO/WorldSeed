import assert from "node:assert/strict";
import test from "node:test";
import { boot } from "../src/host/boot.ts";
import { demo } from "../src/jev-recall-demo.ts";
import { withMemoryRerank, withJevRerank } from "../src/adapters/rerank-world.ts";
import { contextBuilder } from "../src/plugins/context-builder/index.ts";
import { memoryRerank } from "../src/plugins/memory-rerank/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { WorldProfile } from "../src/sdk/index.ts";
import { CONTEXT_V1, type ContextV1, type ContextSourceV1 } from "../src/sdk/services/context.ts";
import { CONTEXT_ORDER_V1, ORDERED_CONTEXT_V1, RECALL_SCORER_V1, type ContextOrderV1, type OrderedContextV1 } from "../src/sdk/services/context-order.ts";
import { RECALL_CONTEXT_V1 } from "../src/sdk/services/recall.ts";
import { TYPED_DECISION_V1, type TypedDecisionV1 } from "../src/sdk/services/typed-decision.ts";
import { VECTOR_RECALL_V1, type VectorRecallV1 } from "../src/sdk/services/vector-recall.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";

type Entry = WorldProfile["plugins"][number];
function provide(name: string, value: unknown, version = "1", id = "fixture-" + name): Entry {
  return { module: { id, version, inject: [], provides: [name], apply(ctx) { ctx.provide(name, value); } }, config: null };
}
const memory = (content: string, memoryKind = "entry") => JSON.stringify({
  memoryKind, memoryId: "private-id-" + content, day: 1, content, evidenceIds: ["private-link"],
});
const score = (n: number) => ({ type: "score" as const, score: n, confidence: 1 });
const response = (a = 0, b = 2) => ({ model: "fixture", answers: { m1: score(a), m2: score(b) } });
const scorer = (evaluate: TypedDecisionV1["evaluate"], version = "1", id?: string) =>
  provide(RECALL_SCORER_V1, { evaluate }, version, id);
const pair = [memory("A"), memory("B")];
const actor = "speaker";
const obs = { self: { id: actor, profile: "PRIVATE PROFILE" }, playerText: "query",
  scene: { location: "PRIVATE PLACE", visibleCharacterIds: [actor] }, recentPublicDialogue: [] };
const actions = [{ id: "dialogue.speak.v1", description: "say", fields: [{ name: "text", description: "say", maxLength: 100 }] }];
const allow = (id: string): boolean => id === actor;

test("campus turn uses Jev wire format, delivers changed order to Pi, preserves today's evidence on failure", async () => {
  const requests: any[] = [];
  const run = (valid: boolean) => demo({ supplier: "typesafe", apiKey: "fake", transport: async (_, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    return Response.json({ model: body.model, answers: valid ? response().answers : {}, usage: { input_tokens: 4, output_tokens: 2 } });
  } });
  const success = await run(true), failed = await run(false);
  assert.equal(success.status, "ranked");
  assert.equal(failed.status, "fallback");
  assert.equal(requests.length, 2);
  const { model, state, questions } = requests[0];
  assert.equal(model, "jev-1.16.0");
  assert.deepEqual(Object.keys(questions), ["m1", "m2"]);
  assert.deepEqual(state, { line: success.line, candidates: { m1: "读书会的表单设计比赛取消了。", m2: "我答应帮读书会做一份新成员登记表。" } });
  assert.equal(success.rows[0].content, state.candidates.m2);
  assert.equal(failed.rows[0].content, state.candidates.m1);
  assert.deepEqual(success.rows.slice(2), failed.rows.slice(2));
  assert.match(JSON.stringify(success.rows), /今天放学再见/);
  assert.doesNotMatch(JSON.stringify(success.rows), /管理员/);
});

function fixture(ordered = true, vector = false) {
  const sources = [{ service: RECALL_CONTEXT_V1, scope: "actor" as const }];
  const faux = fauxProvider({ provider: "rank-test", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const prompts: string[] = [];
  faux.setResponses([r => {
    prompts.push(String(r.messages[0].content));
    return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "ok" } }));
  }]);
  const decision = piDecision({ provider: faux.provider, mode: "offline" }, true, false, vector, ordered ? "rerank" : undefined);
  let active = false;
  const source: ContextSourceV1 = { read() {
    if (vector) assert.ok(active);
    return [memory("A"), memory("today", "evidence"), memory("deny"), memory("diary", "diary"), memory("B"),
      memory("other actor"), memory("X".repeat(3500))].map((text, i) => ({
      id: "fragment-" + i, text, audience: { kind: "actor", actorId: i === 5 ? "someone" : actor },
      stability: "dynamic", required: false, revision: "1", priority: 50,
    }));
  } };
  const prep: VectorRecallV1 = { async refresh() { return 0; }, async withQuery(_, __, build) {
    active = true;
    try { return build(); } finally { active = false; }
  } };
  const profile: WorldProfile = { id: "rank-test", plugins: [
    provide(TYPED_DECISION_V1, { evaluate() { throw Error("wrong scorer"); } }),
    ...(vector ? [provide(VECTOR_RECALL_V1, prep)] : []), provide(RECALL_CONTEXT_V1, source),
    { module: contextBuilder(sources), config: { sources, dynamicChars: 2800 } },
    { module: decision, config: { provider: faux.provider.id, model: "fixture", mode: "offline" } },
  ] };
  return { profile, prompts, active: () => active };
}

test("only permitted post-budget actor entries go on wire after vector build, all other slots unchanged", async () => {
  const { profile, prompts, active } = fixture(true, true);
  const requests: unknown[] = [];
  const ranked = withJevRerank(profile, { supplier: "typesafe", apiKey: "secret-token", transport: async (_, init) => {
    const { state, model } = JSON.parse(String(init?.body));
    requests.push({ active: active(), state });
    return Response.json({ model, answers: response().answers, usage: { input_tokens: 2, output_tokens: 1 } });
  } }, { allow: (id, item) => id === actor && item.text !== "deny" });
  assert.doesNotMatch(JSON.stringify(ranked), /secret-token/);
  const h = await boot(ranked);
  try {
    const before = h.history();
    await h.service<DecisionV1>(DECISION_V1)!.decide(obs, actions);
    assert.deepEqual(requests, [{ active: false, state: { line: "query", candidates: { m1: "A", m2: "B" } } }]);
    const rows = prompts[0].trim().split("\n").map(l => JSON.parse(l)).filter(r => r.source === RECALL_CONTEXT_V1);
    assert.deepEqual(rows.map(r => JSON.parse(r.text).content), ["B", "today", "deny", "diary", "A"]);
    assert.deepEqual(h.history(), before);
  } finally { await h.close(); }
});

test("cold replacement, compatible version, omission and required dependency rejection", async () => {
  const { profile } = fixture();
  const ordinary = fixture(false);
  const h = await boot(ordinary.profile);
  try {
    assert.equal(h.service(ORDERED_CONTEXT_V1), undefined);
    await h.service<DecisionV1>(DECISION_V1)!.decide(obs, actions);
    assert.equal(ordinary.prompts[0], h.service<ContextV1>(CONTEXT_V1)!.build(obs, actions).prompt);
  } finally { await h.close(); }
  await assert.rejects(boot(profile), /plugin_dependency_missing/);
  const first = scorer(async () => response(), "1", "first");
  assert.throws(() => withMemoryRerank(ordinary.profile, first, { allow }), /rerank_profile_invalid/);
  const ranked = withMemoryRerank(profile, first, { allow });
  await assert.rejects(boot({ ...ranked, plugins: ranked.plugins.filter(p => p !== first) }), /plugin_dependency_missing/);
  for (const [provider, reversed] of [
    [first, true], [scorer(async () => response(2, 0), "1", "second"), false],
    [scorer(async () => response(1, 1), "1.1", "second"), false],
  ] as const) {
    const host = await boot(withMemoryRerank(profile, provider, { allow: (_, item) => item.text !== "deny" }));
    try {
      const standard = host.service<ContextV1>(CONTEXT_V1)!.build(obs, actions);
      const prompt = await host.service<OrderedContextV1>(ORDERED_CONTEXT_V1)!.prepare(obs, actions)();
      assert.equal(prompt.startsWith(standard.stablePrefix), true);
      assert.equal(prompt.length, standard.prompt.length);
      assert.equal(prompt === standard.prompt, !reversed);
    } finally { await host.close(); }
  }
});

async function mount(evaluate: TypedDecisionV1["evaluate"], permitted = allow, maxCalls = 5, timeoutMs = 1000) {
  const host = await boot({ id: "ordering", plugins: [scorer(evaluate),
    { module: memoryRerank({ allow: permitted }), config: { maxCalls, timeoutMs } }] });
  return { host, order: host.service<ContextOrderV1>(CONTEXT_ORDER_V1)!.order };
}

test("denied query, single, oversize and bad data skip calls, revoked permission falls back and failed calls count", async () => {
  let enabled = true, calls = 0;
  const { host, order } = await mount(async () => {
    if (++calls === 1) { enabled = false; return response(); }
    throw Error("unavailable");
  }, id => id === actor && enabled, 2);
  try {
    assert.deepEqual(await order("unknown", "query", pair), [0, 1]);
    assert.deepEqual(await order(actor, "query", [pair[0], memory("today", "evidence")]), [0, 1]);
    assert.deepEqual(await order(actor, "query", [pair[0], memory("a".repeat(16000))]), [0, 1]);
    assert.deepEqual(await order(actor, "query", ["{", pair[1]]), [0, 1]);
    assert.equal(calls, 0);
    for (let i = 0; i < 3; i++) {
      enabled = true;
      assert.deepEqual(await order(actor, "query", pair), [0, 1]);
    }
    assert.equal(calls, 2);
  } finally { await host.close(); }
});

test("eight-candidate cap and a concurrent request share one session allowance", async () => {
  const entries = Array.from({ length: 10 }, (_, i) => memory(String(i)));
  const counts: number[] = [];
  const { host, order } = await mount(async request => {
    const keys = Object.keys(request.questions);
    counts.push(keys.length);
    return { model: "fixture", answers: Object.fromEntries(keys.map((key, i) => [key, score(i / 8)])) };
  }, allow, 1);
  try {
    const results = await Promise.all([order(actor, "query", entries), order(actor, "query", entries)]);
    assert.deepEqual(counts, [8]);
    assert.deepEqual(results[0], [7, 6, 5, 4, 3, 2, 1, 0, 8, 9]);
    assert.deepEqual(results[1], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  } finally { await host.close(); }
});

test("replacement order service cannot duplicate, inject or drop context rows", async () => {
  const { profile } = fixture();
  const ranked = withMemoryRerank(profile, scorer(async () => response()), { allow });
  let indices: number[] = [];
  const plugins = ranked.plugins.map(p => p.module.provides.includes(CONTEXT_ORDER_V1)
    ? provide(CONTEXT_ORDER_V1, { async order() { return indices; } }) : p);
  const host = await boot({ ...ranked, plugins });
  try {
    const baseline = host.service<ContextV1>(CONTEXT_V1)!.build(obs, actions);
    const ordered = host.service<OrderedContextV1>(ORDERED_CONTEXT_V1)!;
    for (indices of [[0], [1, 1, 2, 3, 4], [5, 1, 2, 3, 4], [0, 1, 2, 3, 4.5]]) {
      assert.equal(await ordered.prepare(obs, actions)(), baseline.prompt);
    }
  } finally { await host.close(); }
});

test("deadline falls back even for hung providers, cancellation and disposal interrupt pending work", async () => {
  const { host, order } = await mount(async () => new Promise<never>(() => {}), allow, 5, 50);
  try {
    assert.deepEqual(await order(actor, "query", pair), [0, 1]);
    const controller = new AbortController();
    const pending = order(actor, "query", pair, controller.signal);
    controller.abort();
    await assert.rejects(pending, /rerank_cancelled/);
    const closed = assert.rejects(order(actor, "query", pair), /rerank_cancelled/);
    await host.close();
    await closed;
  } finally { await host.close(); }
});
