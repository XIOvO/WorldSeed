import test from "node:test";
import assert from "node:assert/strict";
import { parseHybrid } from "../src/plugins/decision-pi/hybrid.ts";
import { createPresentationStore } from "../src/adapters/stage-presentation.ts";
import { expressionStage } from "../src/adapters/expression.ts";
import type { AssetPack } from "../src/adapters/asset-pack.ts";

const speak = {
  id: "dialogue.speak.v1",
  description: "Speak",
  fields: [{ name: "text", description: "speech", maxLength: 80 }],
};
test("visible expression is separate from private state and speech", () => {
  const parse = (body: string) =>
    parseHybrid("<reply><dialogue>好。</dialogue>" + body + "</reply>", [speak], true);
  const result = parse('<expression>Neutral</expression><state>{"emotion":{"text":"开心"}}</state>');
  assert.equal(result.expression, "neutral");
  assert.deepEqual(result.parts, [{ type: "dialogue", text: "好。" }]);
  assert.deepEqual(result.value, {
    capability: speak.id,
    args: { text: "好。" },
    changes: { emotion: { text: "开心" } },
  });
  assert.equal(parse("").expression, undefined);
  assert.equal(parse("<expression>!!</expression>").expression, "");
  assert.throws(() => parse("<expression>sad</expression><expression>smile</expression>"));
  assert.throws(() => parse("<expression><command>foo</command></expression>"));
});
test("only current pose labels are offered and only committed expressions change the stage", () => {
  const assets = {
    manifest: {
      characters: {
        A: {
          outfits: { A: { poses: { C: ["1", "2"], D: ["3"] } } },
          expressions: { "1": { emotion: "angry" }, "2": { emotion: "neutral" }, "3": { emotion: "sad" } },
        },
      },
    },
    resolveActorSprite: (actor: string, cue?: { pose?: string }) =>
      actor === "A" ? { charId: "A", outfit: "A", pose: cue?.pose ?? "C" } : null,
  } as unknown as AssetPack;
  const cues = new Map<string, { actorId: string; pose: string }>();
  const stage = expressionStage(assets, cues);
  assert.deepEqual(stage.labels("A"), ["angry", "neutral"]);
  assert.deepEqual(stage.labels("B"), []);
  const store = createPresentationStore(stage);
  const parts = [
    { type: "action" as const, text: "微微一笑" },
    { type: "dialogue" as const, text: "好。" },
  ];
  const lines = [{ index: 0, speaker: "A", text: "好。", location: "庭院" }];
  store.stageCandidate("A", parts, undefined, "angry");
  store.discardPending();
  assert.deepEqual(store.commitTurn(1, 0, lines), []);
  for (const [request, want] of [
    ["neutral", "neutral"],
    ["angry", "angry"],
    ["missing", "smile"],
    [undefined, "smile"],
  ] as const) {
    store.stageCandidate("A", parts, undefined, request);
    store.commitTurn(1, 0, lines);
    assert.equal(store.getAutoCues().get("A")?.emotion, want);
  }
  cues.set("A", { actorId: "A", pose: "D" });
  assert.deepEqual(stage.labels("A"), ["sad"]);
});
