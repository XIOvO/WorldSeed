import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { withVectorRecall } from "../src/adapters/vector-world.ts";
import { endMemoryDay } from "../src/adapters/daily-memory.ts";
import { recallCampus } from "../src/worlds/recall-campus.ts";
import { continuousCommissionMemoryCampus } from "../src/worlds/commission-campus.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { openAIEmbeddings } from "../src/plugins/embedding-openai/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { object, type WorldProfile } from "../src/sdk/index.ts";
import { DAILY_GENERATOR_V2, type DailyGeneratorV2 } from "../src/sdk/services/daily-memory.ts";
import { DAILY_GENERATOR_V3, COGNITION_REVIEW_V4, IDENTITY_AUDIT_V3, type EventDailyGenerator } from "../src/sdk/services/event-consumers.ts";
import { ACTIVITY_CLOCK_V1, type ActivityClockV1 } from "../src/sdk/services/activity-clock.ts";
import { PLAYER_CAPABILITY_CATALOG_V1, type PlayerCapabilityCatalogV1 } from "../src/sdk/services/player-capability.ts";
import { EMBEDDING_V1, type EmbeddingV1 } from "../src/sdk/services/embedding.ts";
import { VECTOR_RECALL_V1, type VectorRecallV1 } from "../src/sdk/services/vector-recall.ts";
import { RECALL_CONTEXT_V1 } from "../src/sdk/services/recall.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";

const bind = (name: string, service: unknown): WorldProfile["plugins"][number] => ({
  module: { id: "fixture-" + name, version: "1", inject: [], provides: [name], apply(ctx) { ctx.provide(name, service); } },
  config: null,
});
const actor = "同桌", memory = "我负责建立读书会的线上表单，代号是青柠。";
const query = "昨天拜托你的事情怎么样了？", other = "我们约定周五一起去还书。";
const reply = (text: string) => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text } }));
const vector = (s: string) => s === memory || s === query ? [1, 0] : [0, 1];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "worldseed-vector-"));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  const faux = fauxProvider({ provider: "vector-pi", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const decision = {
    module: piDecision({ provider: faux.provider, mode: "offline" }, true, false, true),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" },
  };
  const calls: string[][] = [];
  const encoder: EmbeddingV1 = {
    space: { provider: "fake", model: "two", revision: "1", dimensions: 2 },
    async embed(texts) { calls.push([...texts]); return texts.map(vector); },
  };
  const options = { file: join(dir, "cache.vectors.sqlite"), saveId: "save", branchId: "first", minCosine: 0.8,
    embedding: bind(EMBEDDING_V1, encoder), allow: (id: string) => id === actor };
  return { cleanup, faux, decision, calls, encoder, options, path: join(dir, "game.sqlite") };
}

test("vector recall: real campus day, save reopen and Pi request use authorized L1 only", async t => {
  const { decision, options, path, faux, calls, cleanup } = setup();
  t.after(cleanup);
  const typed = mockTypedDecision(() => { throw Error("unexpected"); });
  const generator = bind(DAILY_GENERATOR_V3, {
    fits: () => true, async generate(b) {
      return { summary: "校园", entries: b.evidence.filter(e => e.sourceType === "talk.spoke").map(e => ({
        content: String(object(e.payload).reply), importance: 0.8, emotions: [], cues: [], evidenceIds: [e.id],
      })) };
    },
  } satisfies EventDailyGenerator);
  const reviewer = bind(COGNITION_REVIEW_V4, {
    async assess() { return { l2: { impacts: [], knowledge: [] }, identityImpacts: [] }; },
    async revise() { return []; }, async proposeIdentityBatch() { return []; },
  });
  const auditor = bind(IDENTITY_AUDIT_V3, { async auditBatch() { throw Error("unexpected"); } });
  const base = continuousCommissionMemoryCampus(decision, { module: typed, config: null }, { generator, reviewer, auditor });
  const profile = withVectorRecall(base, options);
  const game = await openPlayerWorld(profile, path);
  try {
    await game.opening!.confirm({ name: "新生", class: "class-a" });
    faux.setResponses([fauxAssistantMessage(JSON.stringify({
      capability: "commission.propose.v1", args: { text: "请帮忙整理读书会报名。" },
    }))]);
    await game.explicit({ id: "time.wait", args: { seconds: "4500" } });
    faux.setResponses([reply(memory), reply(other)]);
    await game.speak("谁来负责报名表？", [actor]);
    await game.speak("还有什么安排？", [actor]);
    const now = game.host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1)!.view().second;
    await game.explicit({ id: "time.wait", args: { seconds: String(86430 - now) } });
    await game.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
    await game.explicit({ id: "time.continue", args: {} });
    const prep = game.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!;
    assert.equal(await prep.refresh(actor), 2);
    assert.equal(await prep.refresh(actor), 0);
    assert.deepEqual(calls, [[memory, other]]);
  } finally { await game.close(); }
  const resumed = await openPlayerWorld(profile, path);
  try {
    const { host } = resumed, before = host.history();
    const speech = host.service<PlayerCapabilityCatalogV1>(PLAYER_CAPABILITY_CATALOG_V1)!.resolve("dialogue.speak")!;
    let serial = 0;
    const plan = async (who: string, text: string) => {
      let prompt = "";
      faux.setResponses([r => { prompt = String(r.messages[0].content); return reply("想想。"); }]);
      await speech.plan({ action: { id: "dialogue.speak", args: {} }, input: text, speech: text,
        recipients: [who], requestId: "probe-" + (++serial) });
      return prompt.trim().split("\n").map(x => JSON.parse(x)).filter(r => r.source === RECALL_CONTEXT_V1)
        .map(r => { assert.equal(r.audience.actorId, who); return JSON.parse(r.text); });
    };
    const hits = await plan(actor, query);
    assert.deepEqual(hits.map(h => h.content), [memory]);
    assert.equal(hits[0].day, 1);
    assert.equal(hits[0].evidenceIds.length, 1);
    assert.ok(!(await plan("管理员", query)).some(x => x.content === memory));
    assert.ok(!(await plan(actor, "今天拜托你的事情怎么样了？")).some(x => x.content === memory));
    assert.deepEqual(calls, [[memory, other], [query]]);
    assert.deepEqual(host.history(), before);
  } finally { await resumed.close(); }
});

async function fixture(t: TestContext, timeoutMs = 2000, remote?: WorldProfile["plugins"][number]) {
  const env = setup();
  let allowed = true;
  const generator = bind(DAILY_GENERATOR_V2, {
    fits: () => true, async generate(b) {
      return { summary: "昨天", entries: b.evidence.filter(e => e.speaker.kind === "player").map(e =>
        ({ content: e.text, importance: 0.6, emotions: [], cues: [], evidenceIds: [e.id] })) };
    },
  } satisfies DailyGeneratorV2);
  const base = recallCampus(env.decision, generator);
  const profile = withVectorRecall(base, { ...env.options, embedding: remote ?? env.options.embedding, timeoutMs, allow: (id, item) =>
    allowed && id === actor && item.text !== "禁止外发" && item.text !== "禁止查询" });
  const host = await boot(profile);
  t.after(async () => { await host.close(); env.cleanup(); });
  for (const [i, text] of [memory, other, "禁止外发"].entries())
    host.execute({ id: String(i), type: "talk.say", payload: { character: actor, text } });
  await endMemoryDay(host, "day");
  const service = host.service<VectorRecallV1>(VECTOR_RECALL_V1)!;
  const read = (text: string) => host.service<ContextSourceV1>(RECALL_CONTEXT_V1)!.read({
    scope: "actor", actorId: actor, playerText: text, visibleCharacterIds: [actor], location: "教室",
  }).map(x => JSON.parse(x.text).content);
  const ask = (text: string, signal?: AbortSignal) => service.withQuery(actor, text, () => read(text), signal);
  return { ...env, host, service, ask, read, revoke: () => { allowed = false; } };
}

test("vector recall: scope ends after build, denied text stays local, errors preserve lexical results", async t => {
  const { read, ask, encoder, calls, service } = await fixture(t);
  assert.deepEqual(read(query), []);
  assert.deepEqual(await ask(query), [memory]);
  assert.deepEqual(read(query), []);
  assert.deepEqual(calls, [[memory, other, query]]);
  await ask("禁止查询");
  await ask("昨天发生了什么？");
  assert.equal(calls.length, 1);
  const explicit = "昨天读书会的线上表单由谁来建？";
  const baseline = read(explicit);
  assert.ok(baseline.includes(memory));
  const hybrid = await ask(explicit);
  assert.ok(hybrid.includes(memory) && hybrid.includes(other));
  encoder.embed = async () => { throw Error("offline"); };
  assert.deepEqual(await ask(explicit), baseline);
  assert.deepEqual(await ask(query), []);
  await assert.rejects(service.refresh(actor, true), /offline/);
  await assert.rejects(service.withQuery(actor, query, () => { throw Error("build failed"); }), /build failed/);
});

test("vector recall: simultaneous queries, policy revocation, cancellation and shutdown", async t => {
  const { host, ask, encoder, revoke, service } = await fixture(t);
  await service.refresh(actor);
  let release!: () => void;
  let gate = new Promise<void>(r => { release = r; });
  encoder.embed = async texts => { if (texts.includes(query)) await gate; return texts.map(vector); };
  const first = ask(query);
  assert.deepEqual(await ask("昨日那件事呢？"), [other]);
  release();
  assert.deepEqual(await first, [memory]);
  gate = new Promise<void>(r => { release = r; });
  const late = ask(query);
  revoke();
  release();
  assert.deepEqual(await late, []);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(ask(query, abort.signal), /vector_cancelled/);
  await host.close();
  await assert.rejects(ask(query), /vector_cancelled/);
});

test("vector recall: a stalled encoder times out and cannot publish later", async t => {
  const { encoder, ask, service } = await fixture(t, 75);
  const normal = encoder.embed;
  let finish!: () => void;
  const wait = new Promise<void>(r => { finish = r; });
  encoder.embed = async texts => { await wait; return texts.map(vector); };
  const keepAlive = setTimeout(() => {}, 3000);
  try {
    assert.deepEqual(await ask(query), []);
    finish();
    await new Promise(r => setImmediate(r));
    encoder.embed = normal;
    assert.equal(await service.refresh(actor), 2);
  } finally { clearTimeout(keepAlive); }
});

test("vector recall: actual OpenAI-compatible adapter, reversed data, reopening policy and provider outage", async t => {
  const requests: string[][] = [];
  let unavailable = false;
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    const { input, model } = JSON.parse(String(options.body)) as { input: string[]; model: string };
    requests.push(input);
    if (unavailable) return Response.json({}, { status: 503 });
    return Response.json({ model, data: input.map((text, index) => ({ index, embedding: vector(text) })).reverse() });
  });
  const remote = openAIEmbeddings({ baseUrl: "https://fixture.invalid/v1", apiKey: "fake-test-only",
    provider: "compatible", model: "fixture", revision: "v1", dimensions: 2 });
  const { ask, read, service } = await fixture(t, 2000, remote);
  assert.deepEqual(await ask(query), [memory]);
  assert.deepEqual(requests, [[memory, other, query]]);
  assert.equal(await service.refresh(actor), 0);
  assert.equal(requests.length, 1);
  unavailable = true;
  const explicit = "昨天读书会的线上表单由谁来建？";
  assert.deepEqual(await ask(explicit), read(explicit));
  assert.deepEqual(requests.at(-1), [explicit]);
  unavailable = false;
  assert.deepEqual(await ask(query), [memory]);
  assert.deepEqual(requests.at(-1), [query]);
});

test("vector recall: abort and host close stop pending builds even when an encoder ignores cancellation", async t => {
  for (const mode of ["abort", "shutdown"]) {
    const { service, host, encoder } = await fixture(t);
    const controller = new AbortController();
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    encoder.embed = async texts => { await gate; return texts.map(vector); };
    let built = false;
    const stopped = assert.rejects(service.withQuery(actor, query, () => { built = true; }, controller.signal), /vector_cancelled/);
    if (mode === "abort") controller.abort();
    else await host.close();
    await stopped;
    finish();
    await new Promise(r => setImmediate(r));
    assert.equal(built, false);
  }
});
