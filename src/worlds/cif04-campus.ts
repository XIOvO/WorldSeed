import { object, type WorldProfile } from "../sdk/index.ts";
import { COGNITION_RETRIEVAL_V1 } from "../sdk/services/cognition-retrieval.ts";
import { COGNITION_SOURCE, parseActors } from "../plugins/character-cif/index.ts";
import { parseCif04, type Cif04Profile } from "../plugins/character-cif/profile04.ts";
import { characterActivationCampus } from "./character-activation-campus.ts";

/** Compose last, after selecting the world's evidence and activation providers. */
export function withCif04(base: WorldProfile, profiles: Cif04Profile[]): WorldProfile {
  const rows = base.plugins.filter(p => p.module.id === "character-cif");
  if (rows.length !== 1 || !rows[0].module.inject.includes(COGNITION_RETRIEVAL_V1) ||
      !rows[0].module.provides.includes(COGNITION_SOURCE))
    throw Error("cif04_requires_bounded_cif");
  const entry = rows[0], config = object(entry.config);
  if (Object.hasOwn(config, "cif04")) throw Error("cif04_already_configured");
  // Do not send excluded author notes to the host, initializer, model, or save fingerprint.
  const cif04 = structuredClone(profiles.map(p => {
    if (!Array.isArray(p?.references) || p.references.some(r => !["actor", "latent", "pending", "audit"].includes(r?.use)))
      throw Error("cif04_profile_invalid");
    return { actorId: p.actorId, references: p.references.filter(r => r.use === "actor"), social: p.social };
  }));
  parseCif04(cif04, parseActors(config.actors));
  return { ...base, id: base.id + "-cif04", plugins: base.plugins.map(p => p === entry ?
    { module: entry.module, config: { ...config, cif04 } } : p) };
}

const source = ["campus-classmate-baseline"];
export const campusProfiles04: Cif04Profile[] = [{
  actorId: "同桌",
  references: [
    { id: "leisure", kind: "preferences", use: "actor", basis: "authored", sourceIds: source,
      text: "空闲时喜欢收集旧书里的手写书签。", cues: ["旧书", "书签", "消遣", "图书馆"] },
    { id: "catalog", kind: "knowledge", use: "actor", basis: "authored", sourceIds: source,
      text: "熟悉图书馆借阅流程，不知道未公布的采购计划。", cues: ["借书", "采购", "图书馆"] },
    { id: "craft", kind: "competence", use: "actor", basis: "authored", sourceIds: source,
      text: "能用棉线装订薄册，未学过修复古籍。", cues: ["装订", "修复", "古籍"] },
    { id: "voice", kind: "expressive-style", use: "actor", basis: "authored", sourceIds: source,
      text: "措辞轻快，提出建议时常给对方留一点选择余地。", cues: [] },
    { id: "help", kind: "event-response", use: "actor", basis: "inferred", sourceIds: source,
      text: "面对求助，可能先关心对方希望一起完成还是只要一点提示。", cues: ["帮忙", "帮我"] },
  ],
  social: [
    { entryId: "social-monitor", facet: "interpretation", recognition: "known", cues: ["班长"] },
    { entryId: "social-player", facet: "relationship", recognition: "known", cues: [] },
  ],
}];

export function cif04Campus(...args: Parameters<typeof characterActivationCampus>): WorldProfile {
  return withCif04(characterActivationCampus(...args), campusProfiles04);
}
