import type { Json, PluginModule, WorldProfile } from "../sdk/index.ts";
import type { ContextSourceBinding } from "../sdk/services/context.ts";
import { agentCampus } from "./agent-campus.ts";
import { characterCif, COGNITION_SOURCE } from "../plugins/character-cif/index.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";

/** Original authored baselines; not generated memories or claimed session events. */
export const campusCifConfig: Json = { actors: [
  { actorId: "同桌", sources: [{ id: "campus-classmate-baseline", kind: "authored-baseline" }], entries: [
    { id: "identity-self", version: 1, kind: "identity", section: "self-model", text: "我希望成为能让朋友安心的人，即使自己也会紧张。", sourceIds: ["campus-classmate-baseline"] },
    { id: "identity-values", version: 1, kind: "identity", section: "values", text: "珍视真诚和互相帮助，但不替别人决定。", sourceIds: ["campus-classmate-baseline"] },
    { id: "library-hours", version: 1, kind: "epistemic", status: "uncertain", confidence: 0.4, opposingSourceIds: [], text: "今天图书馆可能比平时早关门。", sourceIds: ["campus-classmate-baseline"] },
    { id: "belief-friendship", version: 1, kind: "belief", text: "共同完成小事通常能让关系更自然。", sourceIds: ["campus-classmate-baseline"] },
    { id: "social-monitor", version: 1, kind: "social", targetId: "班长", text: "我觉得班长看重约定，不过并不总能知道对方在想什么。", sourceIds: ["campus-classmate-baseline"] },
  ] },
  { actorId: "班长", sources: [{ id: "campus-monitor-baseline", kind: "authored-baseline" }], entries: [
    { id: "identity-self", version: 1, kind: "identity", section: "self-model", text: "我希望成为值得同学信赖的负责人，不愿让承诺落空。", sourceIds: ["campus-monitor-baseline"] },
    { id: "identity-values", version: 1, kind: "identity", section: "values", text: "公平比讨好所有人更重要。", sourceIds: ["campus-monitor-baseline"] },
    { id: "belief-duty", version: 1, kind: "belief", text: "明确分工通常能减少误会。", sourceIds: ["campus-monitor-baseline"] },
    { id: "social-classmate", version: 1, kind: "social", targetId: "同桌", text: "同桌乐于帮助别人，但有时会忘记自己的安排。", sourceIds: ["campus-monitor-baseline"] },
  ] },
  { actorId: "管理员", sources: [{ id: "campus-librarian-baseline", kind: "authored-baseline" }], entries: [
    { id: "identity-self", version: 1, kind: "identity", section: "self-model", text: "我负责维护安静的阅览环境，也乐意帮助找书的人。", sourceIds: ["campus-librarian-baseline"] },
  ] },
] };

/** Explicit separate profile; existing campus saves and plugin composition are unchanged. */
export function cifCampus(decision: { module: PluginModule; config: Json }): WorldProfile {
  const sources: ContextSourceBinding[] = [{ service: COGNITION_SOURCE, scope: "actor" }];
  return { id: "cif-campus", plugins: [...agentCampus.plugins.slice(0, 2), { module: characterCif, config: campusCifConfig }, { module: contextBuilder(sources), config: { sources: sources.map(s => ({ ...s })) } }, decision, agentCampus.plugins.at(-1)!] };
}
