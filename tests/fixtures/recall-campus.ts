import assert from "node:assert/strict";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { createSaveManager } from "../../src/adapters/save-manager.ts";
import { openPlayerWorld } from "../../src/adapters/player-world.ts";
import { continuousCommissionMemoryCampus } from "../../src/worlds/commission-campus.ts";
import { mockTypedDecision } from "../../src/plugins/typed-decision-mock/index.ts";
import { piDecision } from "../../src/plugins/decision-pi/index.ts";
import { object, type WorldProfile } from "../../src/sdk/index.ts";
import { ACTIVITY_CLOCK_V1, type ActivityClockV1 } from "../../src/sdk/services/activity-clock.ts";
import { STORY_LIFECYCLE_V1, type StoryLifecycleV1 } from "../../src/sdk/services/story-lifecycle.ts";
import { DAILY_GENERATOR_V3, DAILY_MEMORY_V3, COGNITION_REVIEW_V4, IDENTITY_AUDIT_V3,
  type EventCognitionReview, type EventDailyGenerator, type EventDailyMemory } from "../../src/sdk/services/event-consumers.ts";
import { EMBEDDING_V1, type EmbeddingV1 } from "../../src/sdk/services/embedding.ts";
import { VECTOR_RECALL_V1, type VectorRecallV1 } from "../../src/sdk/services/vector-recall.ts";
import { RECALL_CONTEXT_V1 } from "../../src/sdk/services/recall.ts";

import { PLAYER_CAPABILITY_CATALOG_V1, type PlayerCapabilityCatalogV1 } from "../../src/sdk/services/player-capability.ts";

const bind = (id: string, service: unknown): WorldProfile["plugins"][number] => ({
  module: { id: "test-" + id, version: "1", inject: [], provides: [id], apply(ctx) { ctx.provide(id, service); } },
  config: null,
});
export const actor = "同桌";
export type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
export const diary = (g: Game) => g.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!.read(actor);
export const story = (g: Game) => g.host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1)!.status("reading-list-request");
export const clock = (g: Game) => g.host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1)!.view();
export const refresh = (g: Game) => g.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!.refresh(actor);

export function scenario(root: string, encode: (text: string) => number[], review?: EventCognitionReview) {
  const faux = fauxProvider({ provider: "recall-campus", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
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
  const reviewer = bind(COGNITION_REVIEW_V4, review ?? {
    async assess() { return { l2: { impacts: [], knowledge: [] }, identityImpacts: [] }; },
    async revise() { return []; }, async proposeIdentityBatch() { return []; },
  });
  const auditor = bind(IDENTITY_AUDIT_V3, { async auditBatch() { throw Error("unexpected"); } });
  const profile = continuousCommissionMemoryCampus(decision, { module: typed, config: null }, { generator, reviewer, auditor });
  const embedding = bind(EMBEDDING_V1, {
    space: { provider: "offline", model: "replay", dimensions: 384, revision: "1" },
    async embed(texts) { return texts.map(encode); },
  } satisfies EmbeddingV1);
  const open = () => createSaveManager(root, profile, openPlayerWorld, {
    embedding, minCosine: 0.45, allow: id => id === actor,
  });
  const reply = (text: string) => fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text } }));
  let serial = 0;
  const start = async (game: Game) => {
    await game.opening!.confirm({ name: "新生", class: "class-a" });
    faux.setResponses([fauxAssistantMessage(JSON.stringify({
      capability: "commission.propose.v1", args: { text: "请帮忙整理读书会报名。" },
    }))]);
    await game.explicit({ id: "time.wait", args: { seconds: "4500" } });
    assert.equal(story(game).phase, "active");
  };
  const play = async (g: Game, lines: string[], question = "今天有什么安排？") => {
    const day = clock(g).day;
    for (const line of lines) {
      faux.setResponses([reply(line)]);
      await g.speak(question, [actor]);
    }
    const wait = day * 86400 + 30 - clock(g).second;
    await g.explicit({ id: "time.wait", args: { seconds: String(wait) } });
    if (day === 1) {
      await g.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
      await g.explicit({ id: "time.continue", args: {} });
    }
    assert.equal(clock(g).day, day + 1);
    assert.deepEqual(diary(g).at(-1)?.entries.map(e => e.content), lines, "diary day " + day);
  };
  // Plan without committing the probe. Inspect what actually reached the offline model.
  const promptRows = async (g: Game, text: string, who = actor) => {
    let request = "";
    faux.setResponses([r => { request = String(r.messages[0].content); return reply("我想想。"); }]);
    const speech = g.host.service<PlayerCapabilityCatalogV1>(PLAYER_CAPABILITY_CATALOG_V1)!.resolve("dialogue.speak")!;
    await speech.plan({ action: { id: "dialogue.speak", args: {} }, input: text, speech: text,
      recipients: [who], requestId: "probe-" + (++serial) });
    assert.ok(request.includes(text));
    return request.trim().split("\n").map(x => JSON.parse(x));
  };
  const prompt = async (g: Game, text: string, who = actor) => {
    return (await promptRows(g, text, who)).filter(r => r.source === RECALL_CONTEXT_V1)
      .map(r => { assert.equal(r.audience.actorId, who); return JSON.parse(r.text) as { content: string; day: number | null; memoryKind: string }; });
  };
  return { open, start, play, prompt, promptRows, profile };
}
