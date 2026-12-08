import type { Json, PluginModule, WorldProfile } from "../sdk/index.ts";
import type { IdentityPolicy } from "../sdk/services/identity-check.ts";
import { evolvingCampus } from "./evolving-campus.ts";
import { identityCif, batchIdentityCif, boundedIdentityCif } from "../plugins/character-cif/evolution.ts";
import { cognitionMath } from "../plugins/cognition-math/index.ts";
import { cognitionRetrieval } from "../plugins/cognition-retrieval/index.ts";

const groups = [
  ["self-reflection", "Evidence of meaningful self-understanding or recognition of limitations"],
  ["value-conflict", "Concrete tension between existing values and lived experience"],
  ["autonomy", "Experience directly concerning own agency, autonomy or boundaries"],
  ["responsibility", "Meaningful understanding of responsibility or consequences"],
  ["relationship-reflection", "Self-understanding genuinely challenged through relationships, not merely liking someone"],
  ["sustained-change", "Distinct sustained changes in understanding, not repeated promises"],
  ["alternative-perspective", "Credible alternative perspective directly relevant to identity"],
].map(([id, description]) => ({ id, description, capacity: 60 }));
export const campusIdentityPolicies: IdentityPolicy[] = [
  { actorId: "同桌", targetId: "identity-self", threshold: 180, groups, anchors: ["我希望成为能让朋友安心的人"], minGroups: 4, minDays: 4, minSpanDays: 7 },
  { actorId: "同桌", targetId: "identity-values", threshold: 240, groups, anchors: ["珍视真诚和互相帮助", "不替别人决定"], minGroups: 5, minDays: 6, minSpanDays: 14 },
];
/** Only explicitly configured identity entries are mutable; other characters/entries remain locked. */
export function identityCampus(decision: { module: PluginModule; config: Json }, generator: { module: PluginModule; config: Json }, reviewer: { module: PluginModule; config: Json }, auditor: { module: PluginModule; config: Json }, policies = campusIdentityPolicies): WorldProfile {
  const base = evolvingCampus(decision, generator, reviewer);
  const plugins = base.plugins.filter(p => p.module !== reviewer.module);
  const at = plugins.findIndex(p => p.module.id === "character-cif");
  plugins.splice(at, 1, reviewer, auditor, { module: identityCif, config: { ...(plugins[at].config as object), identityPolicies: structuredClone(policies) } as Json });
  return { id: "identity-campus", plugins };
}

/** New pin: independently replaceable arithmetic and joint audit, old v3 profiles unchanged. */
export function batchIdentityCampus(decision: { module: PluginModule; config: Json }, generator: { module: PluginModule; config: Json }, reviewer: { module: PluginModule; config: Json }, auditor: { module: PluginModule; config: Json }, policies = campusIdentityPolicies, maxIdentityRevisions = 3, calculator = cognitionMath): WorldProfile {
  const base = identityCampus(decision, generator, reviewer, auditor, policies);
  const plugins = [...base.plugins];
  const at = plugins.findIndex(p => p.module.id === "character-cif");
  plugins.splice(at, 1, { module: calculator, config: null }, { module: batchIdentityCif, config: { ...(plugins[at].config as object), maxIdentityRevisions } as Json });
  return { id: "identity-batch-campus", plugins };
}

/** Independent retrieval provider, same versioned cognition-check interfaces. */
export function boundedCognitionCampus(decision: { module: PluginModule; config: Json }, generator: { module: PluginModule; config: Json }, reviewer: { module: PluginModule; config: Json }, auditor: { module: PluginModule; config: Json }, ranker = cognitionRetrieval): WorldProfile {
  const base = batchIdentityCampus(decision, generator, reviewer, auditor);
  const plugins = [...base.plugins];
  const at = plugins.findIndex(p => p.module.id === "character-cif");
  plugins.splice(at, 1, { module: ranker, config: null }, { module: boundedIdentityCif, config: plugins[at].config });
  return { id: "bounded-cognition-campus", plugins };
}
