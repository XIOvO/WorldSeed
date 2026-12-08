import type { Json, PluginModule, WorldProfile } from "../sdk/index.ts";
import type { CheckPolicy, EvidenceGroup } from "../sdk/services/cognition-check.ts";
import { recallCampus } from "./recall-campus.ts";
import { evolvingCif } from "../plugins/character-cif/evolution.ts";
import { campusCifConfig } from "./cif-campus.ts";

const groups: EvidenceGroup[] = [
  { id: "rapport", description: "Enjoyable interaction or conversational compatibility (not mere flattery)", capacity: 60 },
  { id: "shared-interest", description: "Meaningfully shared interests or experiences", capacity: 60 },
  { id: "understanding", description: "Being listened to, understood, or respected", capacity: 60 },
  { id: "reliability", description: "Credible evidence of reliability, not mere promises", capacity: 60 },
  { id: "vulnerability", description: "Voluntary mutual disclosure or emotional openness", capacity: 60 },
  { id: "boundary", description: "Respect or violation of autonomy and boundaries", capacity: 60 },
  { id: "conflict-repair", description: "Handling genuine disagreement or repair", capacity: 60 },
  { id: "major-change", description: "Exceptional highly diagnostic experience, not ordinary praise or an unsupported claim", capacity: 120 },
];
/** Authored world policy; no fixed liking outcome or numeric romance meter. */
export function evolvingCampus(decision: { module: PluginModule; config: Json }, generator: { module: PluginModule; config: Json }, reviewer: { module: PluginModule; config: Json }): WorldProfile {
  const base = recallCampus(decision, generator);
  const config = structuredClone(campusCifConfig) as unknown as { actors: { actorId: string; sources: { id: string; kind: string }[]; entries: { id: string; kind: string; [key: string]: unknown }[] }[] };
  const policies: CheckPolicy[] = [];
  for (const a of config.actors) {
    a.entries.push({ id: "social-player", kind: "social", version: 1, targetId: "player", text: "我对玩家尚无明确的好恶，需要通过相处逐渐了解。", sourceIds: [a.sources[0].id] });
    for (const e of a.entries) {
      if (e.kind === "identity") continue;
      policies.push({ actorId: a.actorId, targetId: e.id, threshold: e.kind === "epistemic" ? 20 : e.kind === "belief" ? 85 : 65,
        groups: e.kind === "social" ? groups : [{ id: "direct", description: "Directly relevant observation or credible statement challenging this cognition", capacity: 60 }, { id: "counterexample", description: "Distinct counterexample or independent source", capacity: 60 }, { id: "context-change", description: "Material change in circumstances", capacity: 100 }] });
    }
  }
  const plugins = base.plugins.filter(p => p.module.id !== "character-cif");
  const at = plugins.findIndex(p => p.module.id === "daily-memory");
  plugins.splice(at, 0, { module: evolvingCif, config: { actors: config.actors, policies } as unknown as Json }, reviewer);
  return { id: "evolving-campus", plugins };
}
