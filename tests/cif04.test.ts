import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { runCognitionTurn } from "../src/adapters/cognition.ts";
import { object, type PluginModule } from "../src/sdk/index.ts";
import { CONTEXT_V1, type ContextSourceV1, type ContextV1 } from "../src/sdk/services/context.ts";
import { COGNITION_RETRIEVAL_V1, type CognitionRetrievalV1 } from "../src/sdk/services/cognition-retrieval.ts";
import { DAILY_GENERATOR_V2 } from "../src/sdk/services/daily-memory.ts";
import { COGNITION_REVIEW_V3, IDENTITY_AUDIT_V2 } from "../src/sdk/services/identity-batch.ts";
import { TURN_V1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { COGNITION_SOURCE } from "../src/plugins/character-cif/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { boundedCognitionCampus } from "../src/worlds/identity-campus.ts";
import { withCif04, campusProfiles04 } from "../src/worlds/cif04-campus.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";

const query = { scope: "actor" as const, actorId: "同桌", location: "教室", visibleCharacterIds: ["同桌"], playerText: "今天下雨了。" };
function fixture(ranker?: PluginModule) {
  const faux = fauxProvider({ provider: "test-cif04", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const decision = { module: piDecision({ provider: faux.provider, mode: "offline" }, true),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" } };
  // No closed days in these tests. No model calls for background jobs.
  const idle = (id: string, service: string) => ({ module: { id, version: "1", inject: [], provides: [service],
    apply(ctx) { ctx.provide(service, {}); } } satisfies PluginModule, config: null });
  const base = boundedCognitionCampus(decision, idle("memory-fixture", DAILY_GENERATOR_V2),
    idle("review-fixture", COGNITION_REVIEW_V3), idle("audit-fixture", IDENTITY_AUDIT_V2), ranker);
  return { base, faux };
}

test("CIF 0.4 routes actor-only references to Pi by topic, keeps optional context out of other roles and history", async () => {
  const { base, faux } = fixture();
  const profiles = structuredClone(campusProfiles04);
  for (const use of ["latent", "pending", "audit"] as const) {
    profiles[0].references.push({ ...profiles[0].references[0], id: use, use, text: "仅研究者可见" });
  }
  const world = withCif04(base, profiles);
  assert.doesNotMatch(JSON.stringify(world), /仅研究者可见/);
  assert.doesNotMatch(JSON.stringify(base.plugins.find(p => p.module.id === "character-cif")!.config), /cif04|手写书签/);
  profiles[0].references[0].text = "装配后修改";
  const host = await boot(world);
  try {
    const source = host.service<ContextSourceV1>(COGNITION_SOURCE)!;
    const rows = source.read(query);
    assert.ok(rows.some(r => r.required && r.id === "identity-self"));
    assert.ok(rows.some(r => !r.required && r.id === "cif04.voice"));
    assert.doesNotMatch(JSON.stringify(rows), /手写书签|装订薄册|social-monitor/);
    assert.match(JSON.stringify(source.read({ ...query, location: "图书馆" })), /手写书签/);
    assert.match(JSON.stringify(source.read({ ...query, visibleCharacterIds: ["同桌", "班长"] })), /主观理解/);
    assert.doesNotMatch(JSON.stringify(source.read({ ...query, actorId: "班长", visibleCharacterIds: ["班长"], playerText: "旧书" })), /cif04\./);
    let sent = "";
    faux.setResponses([ctx => {
      sent = JSON.stringify(ctx.messages);
      return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "需要一起看看吗？" } }));
    }]);
    const turn = host.service<TurnV1>(TURN_V1)!;
    const result = await runCognitionTurn(host, turn, { id: "first", actors: ["同桌"], text: "帮我装订旧书，之后去借书吧。" });
    assert.equal(result.turn.failure, undefined);
    for (const phrase of ["手写书签", "采购计划", "棉线装订", "措辞轻快", "建模推测", "关系与姿态"]) assert.ok(sent.includes(phrase), phrase);
    assert.doesNotMatch(sent, /仅研究者可见|装配后修改/);
    assert.doesNotMatch(JSON.stringify(host.history()), /手写书签|措辞轻快/);
  } finally { await host.close(); }
});

test("CIF 0.4 rejects cross-role sources, unknown kinds, invalid links, duplicate or untrusted runtime entries", async () => {
  const { base } = fixture();
  const invalid = /cif04_profile_invalid/;
  for (const change of [
    (p: typeof campusProfiles04[number]) => { p.references[0].sourceIds = ["campus-monitor-baseline"]; },
    (p: typeof campusProfiles04[number]) => { p.references.push(p.references[0]); },
    (p: typeof campusProfiles04[number]) => { Object.assign(p.references[0], { kind: "constructor" }); },
    (p: typeof campusProfiles04[number]) => { Object.assign(p.references[0], { use: "unknown" }); },
    (p: typeof campusProfiles04[number]) => { p.social[0].entryId = "identity-self"; },
    (p: typeof campusProfiles04[number]) => { p.social[1].recognition = "topic-only"; },
    (p: typeof campusProfiles04[number]) => { p.references[0].cues = [" "]; },
  ]) {
    const input = structuredClone(campusProfiles04);
    change(input[0]);
    assert.throws(() => withCif04(base, input), invalid);
  }
  assert.throws(() => withCif04(agentCampus, campusProfiles04), /requires_bounded/);
  const world = withCif04(base, campusProfiles04);
  assert.throws(() => withCif04(world, campusProfiles04), /already_configured/);
  const config = object(world.plugins.find(p => p.module.id === "character-cif")!.config);
  const injected = structuredClone(campusProfiles04);
  injected[0].references[0].use = "latent";
  config.cif04 = injected;
  await assert.rejects(boot(world), invalid);
});

test("CIF 0.4 filters before ranking, rejects a forged hit and distinguishes a mention from a visible stranger", async () => {
  let forged = false;
  let ids: string[] = [];
  const ranker: PluginModule = { id: "independent-cif04-ranker", version: "1.1.0", inject: [], provides: [COGNITION_RETRIEVAL_V1],
    apply(ctx) { ctx.provide(COGNITION_RETRIEVAL_V1, { rank(_, docs) {
      ids = docs.map(d => d.id);
      return (forged ? ["social-monitor"] : ids).map(id => ({ id, score: 1 }));
    } } satisfies CognitionRetrievalV1); } };
  const { base } = fixture(ranker);
  const profiles = structuredClone(campusProfiles04);
  profiles[0].social[0] = { entryId: "social-monitor", facet: "perspective", recognition: "topic-only", cues: ["班长"] };
  const host = await boot(withCif04(base, profiles));
  try {
    const source = host.service<ContextSourceV1>(COGNITION_SOURCE)!;
    const visible = { ...query, visibleCharacterIds: ["同桌", "班长"] };
    source.read(visible);
    assert.ok(!ids.includes("social-monitor"));
    const mentioned = source.read({ ...visible, playerText: "听说班长请假了。" });
    assert.match(JSON.stringify(mentioned), /对方视角及所知信息的推测（仅话题关联/);
    forged = true;
    assert.throws(() => source.read(visible), /cognition_retrieval_invalid/);
    assert.deepEqual(host.history(), []);
  } finally { await host.close(); }
});

test("CIF 0.4 optional references yield to current observations when the budget is small", async () => {
  const { base } = fixture();
  const world = withCif04(base, campusProfiles04);
  const config = object(world.plugins.find(p => p.module.id === "context-builder")!.config);
  const host = await boot(world);
  const observation = { self: { id: "同桌", profile: "" }, scene: { location: "教室", visibleCharacterIds: ["同桌"] },
    playerText: "帮忙装订旧书", recentPublicDialogue: [] };
  try {
    const built = host.service<ContextV1>(CONTEXT_V1)!.build(observation, []);
    config.dynamicChars = built.prompt.trimEnd().split("\n").at(-1)!.length + 1;
  } finally { await host.close(); }
  const compact = await boot(world);
  try {
    const built = compact.service<ContextV1>(CONTEXT_V1)!.build(observation, []);
    assert.ok(built.omitted >= 4);
    assert.match(built.prompt, /帮忙装订旧书/);
    assert.match(built.prompt, /identity-self/);
    assert.doesNotMatch(built.prompt, /手写书签|措辞轻快/);
  } finally { await compact.close(); }
});
