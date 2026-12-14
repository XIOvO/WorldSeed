import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createSaveManager } from "../src/adapters/save-manager.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { continuousCommissionMemoryCampus } from "../src/worlds/commission-campus.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { object, type WorldProfile } from "../src/sdk/index.ts";
import { ACTIVITY_CLOCK_V1, type ActivityClockV1 } from "../src/sdk/services/activity-clock.ts";
import { STORY_LIFECYCLE_V1, type StoryLifecycleV1 } from "../src/sdk/services/story-lifecycle.ts";
import { DAILY_GENERATOR_V3, DAILY_MEMORY_V3, COGNITION_REVIEW_V4, IDENTITY_AUDIT_V3,
  type EventDailyGenerator, type EventDailyMemory } from "../src/sdk/services/event-consumers.ts";
import { EMBEDDING_V1, type EmbeddingV1 } from "../src/sdk/services/embedding.ts";
import { VECTOR_RECALL_V1, type VectorRecallV1 } from "../src/sdk/services/vector-recall.ts";
import { RECALL_CONTEXT_V1 } from "../src/sdk/services/recall.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";

const bind = (id: string, service: unknown): WorldProfile["plugins"][number] => ({
  module: { id: "test-" + id, version: "1", inject: [], provides: [id], apply(ctx) { ctx.provide(id, service); } },
  config: null,
});
const actor = "同桌";
type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const diary = (g: Game) => g.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!.read(actor);
const story = (g: Game) => g.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.status("reading-list-request");
const clock = (g: Game) => g.host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1)!.view();
const refresh = (g: Game) => g.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!.refresh(actor);
const recall = (g: Game) => {
  const text = "昨天咱们说了什么？";
  return g.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!.withQuery(actor, text, () =>
    g.host.service<ContextSourceV1>(RECALL_CONTEXT_V1)!.read({
      scope: "actor", actorId: actor, location: "图书馆", visibleCharacterIds: [actor], playerText: text,
    }).map(r => JSON.parse(r.text).content));
};

test("save manager: two versions of a campus promise have isolated story, diary and vector recall across restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "save-vector-"));
  const faux = fauxProvider({ provider: "save-pi", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const decision = {
    module: piDecision({ provider: faux.provider, mode: "offline" }, true, false, true),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" },
  };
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
  const profile = continuousCommissionMemoryCampus(decision, { module: typed, config: null }, { generator, reviewer, auditor });
  const embedding = bind(EMBEDDING_V1, {
    space: { provider: "fixture", model: "test", dimensions: 2, revision: "1" },
    async embed(texts) { return texts.map(() => [1, 0]); },
  } satisfies EmbeddingV1);
  const open = () => createSaveManager(root, profile, openPlayerWorld, {
    embedding, minCosine: 0.8, allow: id => id === actor,
  });
  const first = "我来做电子表单，代号青柠。", second = "这次只用纸质登记，代号红枫。";
  async function play(g: Game, line: string) {
    faux.setResponses([fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: line } }))]);
    await g.speak("报名表怎么做？", [actor]);
    await g.explicit({ id: "time.wait", args: { seconds: String(86430 - clock(g).second) } });
    await g.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
    await g.explicit({ id: "time.continue", args: {} });
    assert.equal(await refresh(g), 1);
    assert.deepEqual(await recall(g), [line]);
  }
  let m = open();
  try {
    const original = await m.newGame("校园");
    await m.use(async g => {
      await g.opening!.confirm({ name: "新生", class: "class-a" });
      faux.setResponses([fauxAssistantMessage(JSON.stringify({
        capability: "commission.propose.v1", args: { text: "请帮忙整理读书会报名。" },
      }))]);
      await g.explicit({ id: "time.wait", args: { seconds: "4500" } });
      assert.equal(story(g).phase, "active");
    });
    const state = (g: Game) => ({ story: story(g), clock: clock(g), diary: diary(g), events: g.host.history() });
    const prior = await m.use(state);
    const cp = await m.save("约定前");
    await m.use(g => play(g, first));
    const future = await m.use(state);
    const after = await m.save("约定后");
    const fork = await m.load(cp.number);
    assert.deepEqual(await m.use(state), prior);
    assert.deepEqual(await m.use(recall), []);
    await m.use(g => play(g, second));
    assert.ok(!JSON.stringify(await m.use(state)).includes("青柠"));
    await m.close();
    m = open();
    assert.equal((await m.resume()).branchId, fork.branchId);
    assert.deepEqual(await m.use(recall), [second]);
    await m.resume(original.number);
    assert.deepEqual(await m.use(state), future);
    assert.equal(await m.use(refresh), 0);
    assert.deepEqual(await m.use(recall), [first]);
    // Same diary and same identifiers on a new branch must still use a fresh index partition.
    await m.load(after.number);
    assert.equal(await m.use(refresh), 1);
    assert.deepEqual(await m.use(recall), [first]);
    const db = new DatabaseSync(join(root, "memory.vectors.sqlite"), { readOnly: true });
    try { assert.equal(db.prepare("SELECT COUNT(DISTINCT scope) AS n FROM vectors").get()!.n, 3); }
    finally { db.close(); }
  } finally { await m.close(); rmSync(root, { recursive: true, force: true }); }
});
