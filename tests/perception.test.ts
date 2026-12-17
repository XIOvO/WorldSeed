import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { object, type WorldProfile } from "../src/sdk/index.ts";
import { PERCEPTION_V1, type PerceptionV1 } from "../src/sdk/services/perception.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import { DAILY_GENERATOR_V3, COGNITION_REVIEW_V4, IDENTITY_AUDIT_V3 } from "../src/sdk/services/event-consumers.ts";
import { CONTEXT_V1, type ContextV1 } from "../src/sdk/services/context.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { cif04Campus } from "../src/worlds/cif04-campus.ts";
import { withContinuousGroupDialogue } from "../src/worlds/declared-action-campus.ts";
import { withCharacterPerception } from "../src/worlds/perception.ts";

function fixture() {
  const prompts: string[] = [];
  const decision: WorldProfile["plugins"][number] = {
    module: { id: "capture", version: "1", inject: [CONTEXT_V1], provides: [DECISION_V1], apply(ctx) {
      const builder = ctx.get(CONTEXT_V1) as ContextV1;
      ctx.provide(DECISION_V1, { async decide(o, actions) {
        if (o.self.id === "同桌") prompts.push(builder.build(o, actions).prompt);
        return { capability: "dialogue.speak.v1", args: { text: "早上好。" } };
      } } satisfies DecisionV1);
    } }, config: null,
  };
  // No overnight jobs in these exchanges.
  const idle = (id: string, key: string): WorldProfile["plugins"][number] => ({
    module: { id, version: "1", inject: [], provides: [key], apply(ctx) { ctx.provide(key, {}); } }, config: null,
  });
  const base = withContinuousGroupDialogue(cif04Campus(decision,
    { module: mockTypedDecision(() => { throw Error("explicit_only"); }), config: null },
    idle("generator", DAILY_GENERATOR_V3), idle("review", COGNITION_REVIEW_V4), idle("audit", IDENTITY_AUDIT_V3)));
  const c = object(base.plugins.find(p => p.module.id === "character-cif")!.config);
  const profiles = c.cif04 as { social: {entryId: string; recognition: string}[] }[];
  profiles[0].social.find(e => e.entryId === "social-monitor")!.recognition = "topic-only";
  return { base, world: withCharacterPerception(base), prompts };
}
const opening = { name: "来访者", relationship: "new-student", "private-note": "绝密" };

test("social recognition filters group speakers, transcript and recall without overwriting witnessed speech", async () => {
  const { world, prompts } = fixture();
  const game = await openPlayerWorld(world);
  try {
    await game.opening!.confirm(opening);
    await game.speak("你好。", ["班长", "同桌"]);
    await game.speak("借支笔。", ["同桌"]);
    const view = game.host.service<PerceptionV1>(PERCEPTION_V1)!.view("同桌");
    const alias = view.label("班长");
    assert.notEqual(alias, "班长");
    assert.ok(prompts[0].includes(JSON.stringify([{ speaker: alias, text: "早上好。" }])));
    assert.match(prompts[1], /recentActualUtterances/);
    assert.match(prompts[1], /memoryKind/);
    assert.doesNotMatch(prompts.join(""), /班长|绝密|social-monitor/);
    await game.speak("你认识班长吗？", ["同桌"]);
    assert.match(prompts[2], /仅话题关联/);
    assert.match(prompts[2], /你认识班长吗/);
    assert.equal(game.host.service<PerceptionV1>(PERCEPTION_V1)!.view("同桌").recognizes("班长"), false);
  } finally { await game.close(); }
});

test("GM decision belongs to one observer, survives reopening and can be corrected with newer evidence", async t => {
  const { world, prompts } = fixture();
  const path = mkdtempSync(join(tmpdir(), "ws-perception-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const open = () => openPlayerWorld(world, join(path, "test.sqlite"));
  const game = await open();
  const update = { observerId: "同桌", targetId: "班长", recognized: true };
  const latest = (g: typeof game) => g.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read("同桌").at(-1)!.id;
  let first: string;
  try {
    await game.opening!.confirm(opening);
    await game.speak("早。", ["同桌"]);
    first = latest(game);
    await assert.rejects(game.recordRecognition!({ ...update, targetId: "管理员", evidenceId: first }), /social_evidence_invalid/);
    await game.speak("这位是新来的负责人。", ["同桌"]);
    const command = { ...update, evidenceId: latest(game) };
    const receipt = await game.recordRecognition!(command);
    assert.deepEqual(await game.recordRecognition!(command), receipt);
    const social = game.host.service<PerceptionV1>(PERCEPTION_V1)!;
    assert.ok(social.view("同桌").recognizes("班长"));
    assert.ok(!social.view("班长").recognizes("同桌"));
  } finally { await game.close(); }
  const again = await open();
  try {
    await again.speak("早。", ["同桌"]);
    assert.match(prompts.at(-1)!, /social-monitor/);
    assert.doesNotMatch(prompts.at(-1)!, /仅话题关联/);
    await assert.rejects(again.recordRecognition!({ ...update, evidenceId: first, recognized: false }), /social_evidence_invalid/);
    await again.recordRecognition!({ ...update, evidenceId: latest(again), recognized: false });
    await again.speak("早。", ["同桌"]);
    assert.doesNotMatch(prompts.at(-1)!, /班长|social-monitor/);
  } finally { await again.close(); }
});

test("the original composition remains optional and a missing required view fails at mount", async () => {
  const { base, world } = fixture();
  const plain = await openPlayerWorld(base);
  try { assert.equal(plain.recordRecognition, undefined); } finally { await plain.close(); }
  await assert.rejects(openPlayerWorld({ ...world, plugins: world.plugins.filter(p =>
    !p.module.provides.includes(PERCEPTION_V1)) }), /plugin_dependency_missing/);
});
