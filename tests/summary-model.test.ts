import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { summaryGenerator, withSummaryModel, type SummaryModel } from "../src/adapters/summary-model.ts";
import { consolidateDailyMemory, endMemoryDay, openDailyMemoryWorld } from "../src/adapters/daily-memory.ts";
import { DAILY_MEMORY_V2, DAILY_GENERATOR_V2, parseDailyProposal, type DailyMemoryV2 } from "../src/sdk/services/daily-memory.ts";
import { DAILY_GENERATOR_V3, type EventDailyBrief, type EventDailyGenerator } from "../src/sdk/services/event-consumers.ts";
import { RETRIEVAL_V1, type RetrievalV1 } from "../src/sdk/services/recall.ts";
import { DECISION_V1 } from "../src/sdk/services/turn.ts";
import { recallCampus } from "../src/worlds/recall-campus.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { modelRetry } from "../src/plugins/model-retry/index.ts";
import { runSummaryDemo } from "../src/summary-demo.ts";

function fixture(id = "writer", model = "compact") {
  const faux = fauxProvider({ provider: id, models: [{ id: model }], tokensPerSecond: 100000 });
  const options: SummaryModel = { binding: { provider: faux.provider, mode: "offline" }, model };
  return { faux, options };
}
const entry = (basis: string, evidenceIds = ["e0"]) => ({ basis, evidenceIds, content: "玩家说以前借过雨伞。",
  digest: "听玩家说起借伞。", importance: 0.8, cues: ["雨伞"], emotions: [] });
const result = (basis = "recollection", ids?: string[]) =>
  fauxAssistantMessage(JSON.stringify({ entries: [entry(basis, ids)] }));
const eventBrief = (): EventDailyBrief => ({ actorId: "班长", day: 3, cognition: [], evidence: [
  { id: "hidden-evidence-id", sourceSequence: 9, sourceCommandId: "hidden-command", sourceType: "talk.spoke",
    audience: ["同桌", "班长"], participants: [{ kind: "player" }, { kind: "actor", actorId: "同桌" }], time: null,
    location: "教室", payload: { character: "同桌", player: "我以前借过雨伞。", reply: "我记得是雨衣。" } },
] });
function base() {
  const chat = fixture("scene", "dialogue");
  const decision = { module: piDecision(chat.options.binding, true),
    config: { provider: "scene", model: "dialogue", mode: "offline" } };
  const original = summaryGenerator(fixture("default").options, "dialogue");
  return { world: recallCampus(decision, original), chat };
}

test("two models: player account, actor recollection, added detail, disagreement, denial and bystander", async () => {
  const { chatCalls, summaryCalls, diaries, history } = await runSummaryDemo();
  assert.equal(chatCalls, 3);
  assert.equal(summaryCalls, 2);
  assert.deepEqual(diaries.map(d => d.day), [1, 1]);
  const owner = diaries.find(d => d.actorId === "同桌")!, witness = diaries.find(d => d.actorId === "班长")!;
  assert.match(owner.entries[0].content, /回忆｜听到 玩家/);
  assert.match(owner.entries[1].content, /回忆｜发言者 同桌/);
  assert.match(owner.entries[2].content, /补充｜听到 玩家/);
  assert.match(owner.entries[3].content, /说法有分歧｜发言者 玩家、同桌/);
  assert.equal(owner.entries[3].evidenceIds.length, 2);
  assert.match(owner.summary, /否认｜听到 玩家/);
  assert.match(witness.entries[1].content, /回忆｜听到 同桌/);
  assert.doesNotMatch(witness.summary, /发言者 班长/);
  assert.equal(history.filter(t => t === "talk.spoke").length, 3);
  assert.ok(history.every(t => !t.startsWith("backstory.")));
});

test("replace summary only, select different clients and keep actor-specific recall across SQLite reopen", async t => {
  const dir = mkdtempSync(join(tmpdir(), "summary-model-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { world, chat } = base();
  for (const [provider, model] of [["local-a", "compact"], ["local-b", "quality"]]) {
    const { faux, options } = fixture(provider, model);
    const profile = withSummaryModel(world, options);
    const old = world.plugins.find(p => p.module.provides.includes(DECISION_V1));
    assert.ok(old && profile.plugins.includes(old));
    assert.equal(profile.plugins.filter(p => p.module.provides.includes(DAILY_GENERATOR_V2)).length, 1);
    const path = join(dir, provider + ".sqlite");
    const seen: string[] = [];
    faux.setResponses([0, 1].map(() => ctx => {
      const input = JSON.parse(String(ctx.messages[0].content));
      seen.push(input.actorId);
      assert.equal(input.evidence[0].speaker, "玩家");
      assert.equal(input.evidence[0].id, "e0");
      assert.match(ctx.systemPrompt ?? "", /分歧/);
      return result();
    }));
    const h = await boot(profile, path);
    try {
      h.execute({ id: "past", type: "talk.say", payload: { character: "同桌", text: "以前借过雨伞。" } });
      const day = await endMemoryDay(h, "end");
      assert.deepEqual(day.memory.failures, []);
      assert.deepEqual(seen.sort(), ["同桌", "班长"].sort());
    } finally { await h.close(); }
    const { host, memory } = await openDailyMemoryWorld(profile, path);
    try {
      assert.equal(memory.processed, 0);
      const recall = (actorId: string) => host.service<RetrievalV1>(RETRIEVAL_V1)!.recall({
        actorId, text: "雨伞", day: 1, location: "教室", visibleCharacterIds: [actorId],
      });
      const hit = recall("班长")[0].document;
      assert.match(hit.content, /回忆｜听到 玩家/);
      assert.equal(hit.day, 1);
      assert.notEqual(hit.evidenceIds[0], "e0");
      assert.deepEqual(recall("管理员"), []);
      assert.equal(faux.state.callCount, 2);
      assert.equal(chat.faux.state.callCount, 0);
    } finally { await host.close(); }
  }
});

test("event briefs separate speakers and restore original IDs, wrong recipient fails before dispatch", async () => {
  const { faux, options } = fixture();
  const h = await boot({ id: "events", plugins: [summaryGenerator(options, "events")] });
  try {
    const generator = h.service<EventDailyGenerator>(DAILY_GENERATOR_V3)!;
    const brief = eventBrief();
    faux.setResponses([ctx => {
      const input = String(ctx.messages[0].content);
      assert.doesNotMatch(input, /hidden-command|hidden-evidence-id/);
      assert.deepEqual(JSON.parse(input).evidence.map((e: { speaker: string }) => e.speaker), ["玩家", "同桌"]);
      return result("disagreement", ["e0", "e1"]);
    }]);
    const proposal = parseDailyProposal(await generator.generate(brief));
    assert.deepEqual(proposal.entries[0].evidenceIds, ["hidden-evidence-id"]);
    assert.match(proposal.summary, /说法有分歧｜听到 玩家、同桌/);
    await assert.rejects(generator.generate({ ...brief, actorId: "管理员" }), /daily_evidence_invalid/);
    assert.equal(faux.state.callCount, 1);
  } finally { await h.close(); }
});

test("invalid claims or unsupported references never advance the day, a later retry is idempotent", async () => {
  const { faux, options } = fixture();
  const h = await boot(withSummaryModel(base().world, options));
  try {
    faux.setResponses([result("event"), result("denial", ["foreign"]), result(), result()]);
    h.execute({ id: "past", type: "talk.say", payload: { character: "同桌", text: "以前借过雨伞。" } });
    const day = await endMemoryDay(h, "end");
    assert.deepEqual(day.memory.failures.map(r => r.reason), ["pi_response_invalid", "pi_response_invalid"]);
    const memory = h.service<DailyMemoryV2>(DAILY_MEMORY_V2)!;
    assert.equal(memory.nextDay("班长"), 1);
    assert.deepEqual(memory.read("同桌"), []);
    assert.equal((await consolidateDailyMemory(h)).recorded, 2);
    assert.equal((await consolidateDailyMemory(h)).processed, 0);
    assert.equal(memory.nextDay("班长"), 2);
    assert.equal(faux.state.callCount, 4);
  } finally { await h.close(); }
});

test("revocation prevents retry or acceptance, remote credentials stay outside configuration", async () => {
  const { options, faux } = fixture();
  const remote = { ...options, binding: { ...options.binding, mode: "remote" as const, apiKey: "fake-secret" } };
  assert.throws(() => summaryGenerator(remote, "events"), /summary_grant_required/);
  const denied = summaryGenerator({ ...remote, allow: () => false }, "events");
  assert.doesNotMatch(JSON.stringify(denied), /fake-secret/);
  const h = await boot({ id: "denied", plugins: [denied] });
  try {
    await assert.rejects(h.service<EventDailyGenerator>(DAILY_GENERATOR_V3)!.generate(eventBrief()), /summary_export_denied/);
    assert.equal(faux.state.callCount, 0);
  } finally { await h.close(); }
  for (const valid of [true, false]) {
    let permitted = true;
    const writer = summaryGenerator({ ...options, retry: true, allow: () => permitted }, "events");
    const host = await boot({ id: "retry", plugins: [{ module: modelRetry, config: { baseDelayMs: 0 } }, writer] });
    try {
      faux.setResponses([() => { permitted = false; return valid ? result() : result("event"); }]);
      const count: number = faux.state.callCount;
      await assert.rejects(host.service<EventDailyGenerator>(DAILY_GENERATOR_V3)!.generate(eventBrief()), /summary_export_denied/);
      assert.equal(faux.state.callCount, count + 1);
    } finally { await host.close(); }
  }
});

test("an independently versioned summary provider reuses the same store, and chat can omit summaries", async () => {
  const { world } = base();
  const { faux, options } = fixture();
  const next = withSummaryModel(world, options);
  const plugins = next.plugins.map(p => p.module.provides.includes(DAILY_GENERATOR_V2)
    ? { ...p, module: { ...p.module, version: "2.1.0" } } : p);
  const h = await boot({ ...next, plugins });
  try {
    faux.setResponses([result(), result()]);
    h.execute({ id: "past", type: "talk.say", payload: { character: "同桌", text: "以前借过雨伞。" } });
    assert.equal((await endMemoryDay(h, "end")).memory.recorded, 2);
  } finally { await h.close(); }
  const chat = fixture("chat-only");
  const bare = await boot({ id: "no-summary", plugins: [{
    module: piDecision(chat.options.binding), config: { provider: "chat-only", model: chat.options.model, mode: "offline" },
  }] });
  try {
    assert.ok(bare.service(DECISION_V1));
    assert.equal(bare.service(DAILY_GENERATOR_V2), undefined);
  } finally { await bare.close(); }
});

test("invalid profile and unavailable models fail on assembly, optional retry needs its own dependency", async () => {
  const { options } = fixture();
  assert.throws(() => withSummaryModel({ id: "empty", plugins: [] }, options), /summary_profile_invalid/);
  await assert.rejects(boot({ id: "retry", plugins: [summaryGenerator({ ...options, retry: true }, "events")] }), /plugin_dependency_missing/);
  await assert.rejects(boot({ id: "missing", plugins: [summaryGenerator({ ...options, model: "unknown" }, "events")] }), /pi_model_unavailable/);
});
