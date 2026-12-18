import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createModelAccess, type ModelAccessOptions } from "../src/adapters/model-access.ts";
import { boot } from "../src/host/boot.ts";
import { profileCampus } from "../src/profile-demo.ts";
import { recallCampus } from "../src/worlds/recall-campus.ts";
import { runDailyMemoryTurn, endMemoryDay } from "../src/adapters/daily-memory.ts";
import { TURN_V1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { DAILY_GENERATOR_V2, DAILY_MEMORY_V2, type DailyGeneratorV2, type DailyMemoryV2 } from "../src/sdk/services/daily-memory.ts";
import { COGNITION_REVIEW_V1, type CognitionReviewV1 } from "../src/sdk/services/cognition-check.ts";
import { modelRetry } from "../src/plugins/model-retry/index.ts";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const answer = (data: unknown) => fauxAssistantMessage(JSON.stringify(data));
const empty = () => answer({ entries: [] });
const rates = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 };
const brief = { actorId: "同桌", day: 1, evidence: [], cognition: ["私有信息"] };
function fixture(name = "test-client", model = "example") {
  const faux = fauxProvider({ provider: name, models: [{ id: model, contextWindow: 10000, maxTokens: 4096 }], tokensPerSecond: 100000 });
  const options: ModelAccessOptions = {
    providers: { local: { provider: faux.provider, mode: "offline" } },
    models: { base: { provider: "local", model, maxTokens: 1000, temperature: 0.2, usdPerMillion: rates } },
    defaultModel: "base",
  };
  return { options, faux };
}

test("new profiles reopen with different providers, models and token limits, preserving history and private diaries", async t => {
  const dir = mkdtempSync(join(tmpdir(), "model-access-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "game.sqlite");
  const chat = fixture("chat-old", "actor-one"), notes = fixture("summary-local", "writer");
  const access = createModelAccess({ ...chat.options,
    providers: { ...chat.options.providers, second: notes.options.providers.local },
    models: { ...chat.options.models, diary: { provider: "second", model: "writer" } }, tasks: { summary: "diary" } });
  const profile = recallCampus(access.character(), access.summary("dialogue"));
  assert.doesNotMatch(JSON.stringify(profile), /chat-old|actor-one|summary-local/);
  const first = await boot(profile, path);
  let history;
  try {
    chat.faux.setResponses([answer({ capability: "dialogue.speak.v1", args: { text: "当然记得。" } })]);
    notes.faux.setResponses([0, 1].map(() => answer({ entries: [{ content: "玩家说起借伞", digest: "借伞",
      basis: "recollection", evidenceIds: ["e0"], importance: 0.7, emotions: [], cues: ["伞"] }] })));
    const result = await runDailyMemoryTurn(first, first.service<TurnV1>(TURN_V1)!, { id: "one", actors: ["同桌"], text: "记得那把伞吗？" });
    assert.equal(result.turn.failure, undefined);
    assert.equal((await endMemoryDay(first, "end")).memory.recorded, 2);
    history = first.history();
    assert.deepEqual(access.usage().tasks.map(r => [r.task, r.model, r.calls]), [["character", "actor-one", 1], ["summary", "writer", 2]]);
    assert.equal(access.usage().tasks[1].estimatedUsd, null);
    assert.deepEqual(access.actorUsage("同桌").map(r => [r.task, r.calls]), [["character", 1], ["summary", 1]]);
    assert.deepEqual(access.actorUsage("班长").map(r => r.task), ["summary"]);
    assert.deepEqual(access.actorUsage("管理员"), []);
  } finally { await first.close(); }
  const next = fixture("chat-new", "actor-two");
  next.options.models.base.maxTokens = 1500;
  const switched = createModelAccess(next.options);
  const updated = recallCampus(switched.character(), switched.summary("dialogue"));
  await assert.rejects(boot({ ...updated, id: "another-world" }, path), /composition_incompatible/);
  await assert.rejects(boot(recallCampus(switched.character({ variant: "japanese" }), switched.summary("dialogue")), path), /composition_incompatible/);
  const second = await boot(updated, path);
  try {
    assert.deepEqual(second.history(), history);
    assert.match(second.service<DailyMemoryV2>(DAILY_MEMORY_V2)!.read("同桌")[0].summary, /借伞/);
    assert.equal(second.service<DailyMemoryV2>(DAILY_MEMORY_V2)!.read("管理员").length, 0);
    assert.equal(next.faux.state.callCount, 0);
    next.faux.setResponses([answer({ capability: "dialogue.speak.v1", args: { text: "今天也下雨了。" } })]);
    await runDailyMemoryTurn(second, second.service<TurnV1>(TURN_V1)!, { id: "two", actors: ["同桌"], text: "今天呢？" });
    assert.equal(next.faux.state.callCount, 1);
    assert.ok(second.history().length > history.length);
  } finally { await second.close(); }
});

test("opening GM proposes a draft through the shared client, stays subject to evidence and player review", async () => {
  const { options, faux } = fixture();
  const access = createModelAccess(options);
  const { school, profile } = profileCampus(undefined, true);
  const game = await school.open(profile, ":memory:", { decide: access.opening() });
  const input = { personal: { name: "新生", home: "私宅", biography: "我即将转入本校。" } };
  const proposal = (evidence: string) => answer({ start: "library", suggestions: [{ key: "transfer", value: "yes", evidence }] });
  try {
    faux.setResponses([proposal("我明天毕业"), proposal("我即将转入本校")]);
    const before = game.host.history();
    await assert.rejects(game.player.propose(input), /gm_proposal_invalid/);
    const preview = await game.player.propose(input);
    assert.equal(preview.location, "图书馆");
    assert.equal(preview.answers.transfer, "yes");
    assert.equal(game.player.current(), null);
    assert.deepEqual(game.host.history(), before);
    assert.equal(access.usage().tasks[0].task, "opening");
    assert.equal(access.usage().calls, 2);
  } finally { await game.close(); }
});

test("CIF review works alone and pricing uses actual reported token categories, even for invalid JSON", async () => {
  const { options, faux } = fixture();
  const access = createModelAccess(options);
  const actor = access.cognition();
  const h = await boot({ id: "review", plugins: [{ ...actor, module: { ...actor.module, version: "1.1.0" } }] });
  const review = h.service<CognitionReviewV1>(COGNITION_REVIEW_V1)!;
  const input = { ...brief, identity: [], targets: [], memory: { actorId: "同桌", day: 1, entries: [], summary: "" } };
  try {
    const result = { impacts: [], knowledge: [] };
    faux.setResponses([fauxAssistantMessage("invalid"), (_, opts) => {
      assert.equal(opts?.temperature, 0.2);
      assert.equal(opts?.maxTokens, 1000);
      return answer(result);
    }]);
    await assert.rejects(review.assess(input), /pi_response_invalid/);
    assert.deepEqual(await review.assess(input), result);
    const row = access.usage().tasks[0];
    assert.deepEqual(access.actorUsage("同桌"), [row]);
    assert.equal(row.calls, 2);
    assert.ok(row.input + row.cacheWrite > 0 && row.output > 0);
    assert.ok(Math.abs(access.usage().pricedUsd - (row.input + row.cacheWrite + row.cacheRead * 0.1 + 2 * row.output) / 1e6) < 1e-8);
    row.calls = 0;
    assert.equal(access.usage().tasks[0].calls, 2);
    assert.doesNotMatch(JSON.stringify(access.usage()), /私有信息/);
    assert.equal(h.service(DAILY_GENERATOR_V2), undefined);
  } finally { await h.close(); }
});

test("one queue across tasks, cancellation and revoked grants prevent queued transmissions", async () => {
  const { options, faux } = fixture();
  let permitted = true;
  const access = createModelAccess({ ...options, allow: () => permitted, limits: { concurrency: 1, maxQueued: 1 } });
  const h = await boot({ id: "bounded", plugins: [access.summary("dialogue"), access.cognition()] });
  const writer = h.service<DailyGeneratorV2>(DAILY_GENERATOR_V2)!;
  const review = h.service<CognitionReviewV1>(COGNITION_REVIEW_V1)!;
  const input = { ...brief, identity: [], targets: [], memory: { actorId: "同桌", day: 1, entries: [], summary: "" } };
  const hold = latch();
  const started = latch();
  try {
    faux.setResponses([async () => { started.resolve(); await hold.promise; return empty(); }]);
    const first = writer.generate(brief);
    await started.promise;
    const controller = new AbortController();
    const second = review.assess(input, controller.signal);
    assert.equal(access.usage().queued, 1);
    await assert.rejects(writer.generate(brief), /model_queue_full/);
    controller.abort();
    await assert.rejects(second, /pi_cancelled/);
    const third = review.assess(input);
    const failures = Promise.all([assert.rejects(first, /model_export_denied/), assert.rejects(third, /model_export_denied/)]);
    permitted = false;
    hold.resolve();
    await failures;
    assert.equal(faux.state.callCount, 1);
    assert.equal(access.usage().calls, 1);
  } finally { hold.resolve(); await h.close(); }
});

test("concurrent budget reservations, settlement and request caps are shared by all attempts", async () => {
  const { options, faux } = fixture();
  const access = createModelAccess({ ...options, limits: { concurrency: 2, budgetUsd: 0.018, maxCalls: 2 } });
  const h = await boot({ id: "cost", plugins: [access.summary("dialogue")] });
  const writer = h.service<DailyGeneratorV2>(DAILY_GENERATOR_V2)!;
  const hold = latch();
  const started = latch();
  try {
    faux.setResponses([async () => { started.resolve(); await hold.promise; return empty(); }, empty()]);
    const first = writer.generate(brief);
    await started.promise;
    assert.equal(access.usage().reservedUsd, 0.012);
    await assert.rejects(writer.generate(brief), /model_budget_exceeded/);
    hold.resolve();
    await first;
    assert.equal(access.usage().reservedUsd, 0);
    await writer.generate(brief);
    await assert.rejects(writer.generate(brief), /model_call_limit/);
    assert.equal(faux.state.callCount, 2);
  } finally { hold.resolve(); await h.close(); }
});

test("a transport failure without usage keeps a conservative reservation and hides the provider body", async () => {
  const { options, faux } = fixture();
  const access = createModelAccess({ ...options, limits: { budgetUsd: 0.018 } });
  const h = await boot({ id: "unpriced-result", plugins: [access.summary("dialogue")] });
  const writer = h.service<DailyGeneratorV2>(DAILY_GENERATOR_V2)!;
  try {
    faux.setResponses([() => { throw Error("private-provider-body"); }, empty()]);
    await assert.rejects(writer.generate(brief), /pi_request_failed/);
    assert.equal(access.usage().tasks[0].missingUsage, 1);
    assert.equal(access.usage().uncertainUsd, 0.012);
    assert.doesNotMatch(JSON.stringify(access.usage()), /private-provider-body/);
    await assert.rejects(writer.generate(brief), /model_budget_exceeded/);
    assert.equal(faux.state.callCount, 1);
  } finally { await h.close(); }
});

test("per-attempt limits cover retries and invalid model results", async () => {
  const { options, faux } = fixture();
  const access = createModelAccess({ ...options, limits: { maxCalls: 1 } });
  const h = await boot({ id: "retry", plugins: [
    { module: modelRetry, config: { baseDelayMs: 0 } }, access.summary("dialogue", undefined, true),
  ] });
  try {
    faux.setResponses([fauxAssistantMessage("bad json"), empty()]);
    await assert.rejects(h.service<DailyGeneratorV2>(DAILY_GENERATOR_V2)!.generate(brief), /model_call_limit/);
    assert.equal(faux.state.callCount, 1);
  } finally { await h.close(); }
});

test("credentials stay transient, explicit remote and actor grants both apply before sending", async () => {
  const { options, faux } = fixture();
  options.providers.local = { provider: faux.provider, mode: "remote", apiKey: "private-test-key" };
  assert.throws(() => createModelAccess(options), /model_grant_required/);
  const access = createModelAccess({ ...options, allow: route => route.task === "opening" });
  assert.throws(() => access.summary("events"), /summary_grant_required/);
  const profile = { id: "remote", plugins: [access.summary("dialogue", () => true)] };
  assert.doesNotMatch(JSON.stringify([profile, access]), /private-test-key/);
  const h = await boot(profile);
  try {
    await assert.rejects(h.service<DailyGeneratorV2>(DAILY_GENERATOR_V2)!.generate(brief), /model_export_denied/);
    assert.equal(faux.state.callCount, 0);
  } finally { await h.close(); }
});

test("bad task configuration is rejected and omitted routes never silently select another model", async () => {
  const { options } = fixture();
  assert.throws(() => createModelAccess({ ...options, tasks: { summary: "bad" } }), /model_route_invalid/);
  assert.throws(() => createModelAccess({ ...options, defaultModel: undefined }).character(), /model_route_missing/);
  assert.throws(() => createModelAccess({ ...options, limits: { concurrency: 0 } }), /model_config_invalid/);
  assert.throws(() => createModelAccess({ ...options, models: { base: { provider: "local", model: "absent" } } }), /pi_model_unavailable/);
  const access = createModelAccess(options);
  const entry = access.summary("dialogue");
  await assert.rejects(boot({ id: "bad", plugins: [{ ...entry, config: { schema: 1, task: "opening" } }] }), /model_task_mismatch/);
  const h = await boot({ id: "optional", plugins: [access.cognition(4), access.identity(3), access.initialization(), access.passage()] });
  await h.close();
  delete options.models.base.usdPerMillion;
  assert.throws(() => createModelAccess({ ...options, limits: { budgetUsd: 1 } }), /model_price_required/);
});
