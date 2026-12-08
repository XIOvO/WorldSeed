import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { catchUpEvidence } from "../src/adapters/evidence.ts";
import { consolidateMemory, openMemoryWorld, runMemoryTurn } from "../src/adapters/memory.ts";
import { memoryCampus } from "../src/worlds/memory-campus.ts";
import { evidenceCampus } from "../src/worlds/evidence-campus.ts";
import { piMemoryGenerator } from "../src/plugins/decision-pi/index.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { DECISION_V1, TURN_V1, type DecisionV1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { EVIDENCE_V1, type EvidenceV1 } from "../src/sdk/services/evidence.ts";
import { MEMORY_V1, MEMORY_COMMIT, MEMORY_GENERATOR_V1, type MemoryV1, type MemoryBrief, type MemoryGeneratorV1, type MemoryProposal } from "../src/sdk/services/memory.ts";

const decision: PluginModule = { id: "memory-test-decision", version: "1", inject: [], provides: [DECISION_V1], apply(ctx) { const service: DecisionV1 = { async decide() { return { capability: "dialogue.speak.v1", args: { text: "我会记得这个约定。" } }; } }; ctx.provide(DECISION_V1, service); } };
const binding = { module: decision, config: null };
function proposal(brief: MemoryBrief): MemoryProposal { const e = brief.evidence[0]; return { remember: true, summary: "我听到了一次约定。", interpretation: "我可能因此感到安心。", emotions: ["安心"], cues: ["约定"], importance: 0.8, evidenceIds: [e.id], details: [{ evidenceId: e.id, quote: e.text.slice(0, 10) }] }; }
const generator = (generate: MemoryGeneratorV1["generate"]): PluginModule => ({ id: "memory-fixture-generator", version: "1", inject: [], provides: [MEMORY_GENERATOR_V1], apply(ctx) { ctx.provide(MEMORY_GENERATOR_V1, { generate }); } });
const memory = (host: Awaited<ReturnType<typeof boot>>) => host.service<MemoryV1>(MEMORY_V1)!;
const evidence = (host: Awaited<ReturnType<typeof boot>>) => host.service<EvidenceV1>(EVIDENCE_V1)!;
const talk = (id: string, character = "同桌") => ({ id, type: "talk.say", payload: { character, text: "我们约好一起准备活动。" } });

test("L1 uses threshold and one model call per actor window; actual Pi faux produces remember or skip with independent cognition", async () => {
  const faux = fauxProvider({ provider: "memory-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses([context => {
    const msg = context.messages[0]; assert.equal(msg.role, "user"); const b: MemoryBrief = JSON.parse(msg.content as string);
    assert.equal(b.window.actorId, "同桌"); assert.equal(b.evidence.length, 6);
    assert.ok(b.evidence.every(e => e.recipientId === "同桌" && e.kind === "utterance"));
    assert.equal(b.evidence[0].speaker.kind, "player"); assert.equal(b.evidence[1].speaker.kind, "actor");
    assert.ok(b.cognition.some(t => t.includes("让朋友安心"))); assert.ok(!b.cognition.some(t => t.includes("公平比讨好所有人更重要")));
    assert.equal(context.tools, undefined); return fauxAssistantMessage(JSON.stringify(proposal(b)));
  }, context => {
    const msg = context.messages[0]; assert.equal(msg.role, "user"); const b: MemoryBrief = JSON.parse(msg.content as string);
    assert.equal(b.window.actorId, "班长"); assert.ok(b.cognition.some(t => t.includes("公平比讨好所有人更重要"))); return fauxAssistantMessage(JSON.stringify({ remember: false }));
  }]);
  const provider = { module: piMemoryGenerator({ provider: faux.provider, mode: "offline" }), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } };
  const host = await boot(memoryCampus(binding, provider));
  try {
    for (let i = 0; i < 2; i++) { host.execute(talk(`talk-${i}`)); catchUpEvidence(host); assert.equal((await consolidateMemory(host)).processed, 0); }
    assert.equal(faux.state.callCount, 0);
    const result = await runMemoryTurn(host, host.service<TurnV1>(TURN_V1)!, { id: "third", actors: ["同桌"], text: "请记住约定。" });
    assert.equal(result.turn.failure, undefined); assert.deepEqual(result.memory, { processed: 2, remembered: 1, skipped: 1, failures: [] });
    const episode = memory(host).read("同桌")[0]; assert.equal(episode.actorId, "同桌"); assert.equal(episode.importance, 0.8);
    assert.ok(evidence(host).read("同桌").some(e => e.id === episode.evidenceIds[0] && e.text.includes(episode.details[0].quote)));
    assert.deepEqual(memory(host).read("班长"), []); assert.equal(memory(host).cursor("班长"), memory(host).cursor("同桌"));
    assert.equal(memory(host).cursor("管理员"), 0);
    assert.equal((await consolidateMemory(host)).processed, 0); assert.equal(faux.state.callCount, 2);
    assert.equal(host.history().filter(e => e.type === "talk.spoke").length, 3);
  } finally { await host.close(); }
});

test("L1 rejects foreign IDs and invented quotes, preserves evidence and cursor, accepts retry", async () => {
  let mode = "foreign", foreignId = "";
  const g = generator(async b => {
    if (b.window.actorId === "班长") return { remember: false };
    const p = proposal(b); assert.equal(p.remember, true);
    if (mode === "foreign") return { ...p, evidenceIds: [foreignId] };
    if (mode === "quote") return { ...p, details: [{ evidenceId: p.evidenceIds[0], quote: "没有说过的话" }] };
    if (mode === "malformed") return { remember: true };
    return p;
  });
  const host = await boot(memoryCampus(binding, { module: g, config: null }, 1));
  try {
    host.execute(talk("one")); catchUpEvidence(host);
    foreignId = evidence(host).read("班长")[0].id;
    const first = await consolidateMemory(host); assert.equal(first.failures[0].reason, "memory_evidence_invalid"); assert.equal(first.skipped, 1);
    for (const [m, error] of [["quote", "memory_evidence_invalid"], ["malformed", "memory_proposal_invalid"]]) { mode = m; assert.equal((await consolidateMemory(host)).failures[0].reason, error); assert.equal(memory(host).cursor("同桌"), 0); }
    assert.equal(evidence(host).read("同桌").length, 2); assert.deepEqual(memory(host).read("同桌"), []);
    assert.throws(() => host.execute({ id: "bad", type: MEMORY_COMMIT, payload: {} }), /command_unavailable/);
    mode = "good";
    assert.equal((await consolidateMemory(host)).remembered, 1); assert.equal(memory(host).read("同桌").length, 1);
    assert.equal((await consolidateMemory(host)).processed, 0);
  } finally { await host.close(); }
});

test("failed generation survives real SQLite close/reopen; successful skip and memory do not replay", async () => {
  let failing = true, calls = 0;
  const g = generator(async b => { calls++; if (failing && b.window.actorId === "同桌") throw Error("private provider body"); return b.window.actorId === "班长" ? { remember: false } : proposal(b); });
  const profile = memoryCampus(binding, { module: g, config: null }, 1), dir = mkdtempSync(join(tmpdir(), "world-seed-l1-"));
  try {
    const path = join(dir, "world.sqlite"), h = await boot(profile, path);
    try { h.execute(talk("one")); catchUpEvidence(h); const failed = await consolidateMemory(h); assert.equal(failed.failures[0].reason, "memory_generation_failed"); assert.equal(memory(h).cursor("同桌"), 0); assert.ok(memory(h).cursor("班长") > 0); } finally { await h.close(); }
    failing = false;
    const reopened = await openMemoryWorld(profile, path);
    try { assert.equal(reopened.memory.remembered, 1); assert.equal(calls, 3); assert.equal(memory(reopened.host).read("同桌").length, 1); assert.equal((await consolidateMemory(reopened.host)).processed, 0); } finally { await reopened.host.close(); }
    const again = await openMemoryWorld(profile, path);
    try { assert.equal(again.memory.processed, 0); assert.equal(memory(again.host).read("同桌").length, 1); assert.equal(calls, 3); } finally { await again.host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("explicit flush closes short window; stale candidate cannot write; unrelated world facts remain", async () => {
  let started!: () => void, release!: () => void;
  const entered = new Promise<void>(r => { started = r; }), pending = new Promise<void>(r => { release = r; });
  let slow = true;
  const g = generator(async b => { if (b.window.actorId === "同桌" && slow) { started(); await pending; } return proposal(b); });
  const host = await boot(memoryCampus(binding, { module: g, config: null }));
  try {
    host.execute(talk("one")); catchUpEvidence(host); assert.equal((await consolidateMemory(host)).processed, 0);
    const task = consolidateMemory(host, true); await entered;
    const moved = host.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } }); release();
    const result = await task; assert.equal(result.failures[0].reason, "prepared_stale"); assert.equal(memory(host).cursor("同桌"), 0);
    slow = false; assert.equal((await consolidateMemory(host, true)).remembered, 1); assert.equal(memory(host).read("同桌").length, 1);
    assert.deepEqual(host.history().filter(e => e.commandId === moved.commandId), moved.events);
  } finally { release(); await host.close(); }
  const base = await boot(evidenceCampus(binding));
  try { assert.equal((await consolidateMemory(base)).processed, 0); base.execute(talk("base")); assert.equal(catchUpEvidence(base).processed, 1); } finally { await base.close(); }
});

test("actual Pi L1 reuses the same bounded format retry and stops after quota failure", async () => {
  const faux = fauxProvider({ provider: "memory-retry", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses([fauxAssistantMessage("not JSON"), context => {
    const msg = context.messages[0]; assert.equal(msg.role, "user"); return fauxAssistantMessage(JSON.stringify(proposal(JSON.parse(msg.content as string))));
  }, fauxAssistantMessage("", { stopReason: "error", errorMessage: '429: {"error":{"code":"quota_exceeded"}}' })]);
  const provider = { module: piMemoryGenerator({ provider: faux.provider, mode: "offline" }), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } };
  const profile = memoryCampus(binding, provider, 1);
  const host = await boot({ ...profile, plugins: profile.plugins.map(p => p.module.id === "model-retry" ? { ...p, config: { maxRetries: 1, baseDelayMs: 0 } } : p) });
  try {
    host.execute(talk("one")); catchUpEvidence(host);
    const result = await consolidateMemory(host);
    assert.equal(result.remembered, 1); assert.deepEqual(result.failures, [{ actorId: "班长", reason: "model_quota_exhausted" }]);
    assert.equal(faux.state.callCount, 3); assert.equal(memory(host).cursor("班长"), 0); assert.equal(evidence(host).read("班长").length, 2);
  } finally { await host.close(); }
});
