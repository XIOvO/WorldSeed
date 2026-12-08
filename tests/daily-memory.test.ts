import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage, type Context } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { catchUpEvidence } from "../src/adapters/evidence.ts";
import { consolidateDailyMemory, endMemoryDay, openDailyMemoryWorld } from "../src/adapters/daily-memory.ts";
import { dailyMemoryCampus } from "../src/worlds/daily-memory-campus.ts";
import { evidenceCampus } from "../src/worlds/evidence-campus.ts";
import { piDailyMemoryGenerator } from "../src/plugins/decision-pi/index.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { DAILY_MEMORY_V2, DAILY_GENERATOR_V2, DAILY_COMMIT, type DailyBrief, type DailyGeneratorV2, type DailyMemoryV2 } from "../src/sdk/services/daily-memory.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../src/sdk/services/day-clock.ts";
import { EVIDENCE_V1, type EvidenceV1 } from "../src/sdk/services/evidence.ts";

const decision: PluginModule = { id: "daily-test-decision", version: "1", inject: [], provides: [DECISION_V1], apply(ctx) { ctx.provide(DECISION_V1, { async decide() { return { capability: "dialogue.speak.v1", args: { text: "好的。" } }; } } satisfies DecisionV1); } };
const binding = { module: decision, config: null };
const generator = (g: DailyGeneratorV2): PluginModule => ({ id: "daily-test-generator", version: "1", inject: [], provides: [DAILY_GENERATOR_V2], apply(ctx) { ctx.provide(DAILY_GENERATOR_V2, g); } });
const memory = (h: Awaited<ReturnType<typeof boot>>) => h.service<DailyMemoryV2>(DAILY_MEMORY_V2)!;
const talk = (id: string, text: string, character = "同桌") => ({ id, type: "talk.say", payload: { character, text } });
const proposal = (b: DailyBrief) => ({ entries: b.evidence.map(e => ({ content: e.text, importance: 0.8, emotions: [], cues: ["约定"], evidenceIds: [e.id] })), summary: "今日经历。" });
const next = (h: Awaited<ReturnType<typeof boot>>, id: string) => h.execute({ id, type: "clock.next-day", payload: null });

test("daily L1 uses committed date, not location/count; actual Pi faux generates separate entries and summary with actor isolation", async () => {
  const faux = fauxProvider({ provider: "daily-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const seen: DailyBrief[] = [];
  faux.setResponses([0, 1, 2].map(() => (context: Context) => {
    const msg = context.messages[0]; assert.equal(msg.role, "user");
    const brief: DailyBrief = JSON.parse(msg.content as string); seen.push(brief);
    assert.ok(brief.evidence.every(e => e.recipientId === brief.actorId));
    assert.equal(brief.day, 1); assert.equal(context.tools, undefined);
    return fauxAssistantMessage(JSON.stringify(proposal(brief)));
  }));
  const provider = { module: piDailyMemoryGenerator({ provider: faux.provider, mode: "offline" }), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } };
  const h = await boot(dailyMemoryCampus(binding, provider));
  try {
    for (let i = 0; i < 7; i++) h.execute(talk(`a${i}`, `约定${i}`));
    h.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } });
    h.execute(talk("library", "图书馆的事", "管理员"));
    catchUpEvidence(h);
    assert.equal((await consolidateDailyMemory(h)).processed, 0); assert.equal(faux.state.callCount, 0);
    const r = await endMemoryDay(h, "day-one");
    assert.deepEqual(r.memory, { processed: 3, recorded: 3, failures: [] });
    assert.equal(h.service<DayClockV1>(DAY_CLOCK_V1)!.day(), 2);
    assert.equal(faux.state.callCount, 3);
    assert.equal(seen[0].evidence.length, 14);
    assert.ok(seen[0].cognition.some(t => t.includes("让朋友安心")));
    const day = memory(h).read("同桌")[0];
    assert.equal(day.entries.length, 14); assert.equal(day.summary, "今日经历。");
    assert.equal(new Set(day.entries.map(e => e.id)).size, 14);
    assert.equal((await endMemoryDay(h, "day-one")).memory.processed, 0);
    assert.equal(faux.state.callCount, 3);
  } finally { await h.close(); }
});

test("closed date waits for complete evidence delivery; another date cannot leak backwards; SQLite retry is idempotent", async () => {
  let fail = true; const seen: DailyBrief[] = [];
  const g = generator({ fits: () => true, async generate(b) { seen.push(b); if (fail && b.actorId === "同桌") throw Error("private provider body"); return proposal(b); } });
  const profile = dailyMemoryCampus(binding, { module: g, config: null }), dir = mkdtempSync(join(tmpdir(), "daily-memory-")), path = join(dir, "world.sqlite");
  try {
    const h = await boot(profile, path);
    try {
      h.execute(talk("one", "第一天")); next(h, "date");
      h.execute(talk("two", "第二天"));
      assert.equal((await consolidateDailyMemory(h)).processed, 0); assert.equal(seen.length, 0);
      catchUpEvidence(h, 1);
      const r = await consolidateDailyMemory(h); assert.equal(r.failures[0].reason, "daily_generation_failed");
      assert.equal(memory(h).nextDay("同桌"), 1); assert.equal(memory(h).nextDay("班长"), 2);
      assert.equal(memory(h).read("管理员").length, 0);
    } finally { await h.close(); }
    fail = false;
    const { host, memory: r } = await openDailyMemoryWorld(profile, path);
    try {
      assert.equal(r.recorded, 1); assert.ok(memory(host).read("同桌")[0].entries.some(e => e.content === "第一天"));
      assert.ok(!seen.some(b => b.evidence.some(e => e.text === "第二天")));
      assert.equal((await consolidateDailyMemory(host)).processed, 0);
      await endMemoryDay(host, "date2");
      assert.equal(memory(host).read("同桌").length, 2);
      assert.throws(() => host.execute({ id: "bad", type: DAILY_COMMIT, payload: {} }), /command_unavailable/);
    } finally { await host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("budget splitting aggregates the same day atomically, foreign references fail without cursor advance", async () => {
  let foreign = ""; let bad = true; let calls = 0;
  const g = generator({ fits: b => b.evidence.length <= 2, async generate(b) {
    calls++; const p = proposal(b);
    if (bad && b.actorId === "同桌" && b.evidence.some(e => e.text === "第二条")) p.entries[0].evidenceIds = [foreign];
    return p;
  } });
  const h = await boot(dailyMemoryCampus(binding, { module: g, config: null }));
  try {
    h.execute(talk("one", "第一条")); h.execute(talk("two", "第二条")); catchUpEvidence(h);
    foreign = h.service<EvidenceV1>(EVIDENCE_V1)!.read("班长")[0].id;
    const r = await endMemoryDay(h, "date");
    assert.equal(r.memory.failures[0].reason, "daily_evidence_invalid"); assert.equal(memory(h).nextDay("同桌"), 1); assert.deepEqual(memory(h).read("同桌"), []);
    bad = false; const before = calls;
    assert.equal((await consolidateDailyMemory(h)).recorded, 1); assert.equal(calls - before, 2);
    const day = memory(h).read("同桌")[0]; assert.equal(day.entries.length, 4); assert.equal(day.summary, "今日经历。\n今日经历。");
  } finally { await h.close(); }
  const base = await boot(evidenceCampus(binding));
  try { assert.equal((await consolidateDailyMemory(base)).processed, 0); base.execute(talk("base", "普通对话")); } finally { await base.close(); }
});

test("late daily candidate cannot commit; explicit empty memory still closes the date", async () => {
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(r => { entered = r; }), pending = new Promise<void>(r => { release = r; });
  let slow = true;
  const g = generator({ fits: () => true, async generate(b) {
    if (b.actorId === "同桌" && slow) { entered(); await pending; }
    return { entries: [], summary: "" };
  } });
  const h = await boot(dailyMemoryCampus(binding, { module: g, config: null }));
  try {
    h.execute(talk("one", "日常寒暄")); catchUpEvidence(h); next(h, "day");
    const task = consolidateDailyMemory(h); await started;
    h.execute(talk("two", "次日")); release();
    const result = await task; assert.equal(result.failures[0].reason, "prepared_stale"); assert.equal(memory(h).nextDay("同桌"), 1);
    slow = false; assert.equal((await consolidateDailyMemory(h)).recorded, 1);
    assert.deepEqual(memory(h).read("同桌")[0].entries, []); assert.equal(memory(h).nextDay("同桌"), 2);
  } finally { release(); await h.close(); }
});
