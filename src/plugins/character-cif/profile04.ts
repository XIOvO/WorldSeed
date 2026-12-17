import type { PerceptionV1 } from "../../sdk/services/perception.ts";
import type { Json } from "../../sdk/index.ts";
import type { ContextFragment, ContextQuery } from "../../sdk/services/context.ts";
import type { Actor, Entry } from "./index.ts";

const labels = {
  preferences: "稳定偏好与日常习惯（不代表当前意图）",
  knowledge: "知识范围与盲区",
  competence: "能力与局限（不授予行动权限或保证成功）",
  "expressive-style": "表达风格参考（不决定立场）",
  "event-response": "情境评价倾向（允许例外）",
};
const facets = {
  portrait: "对象画像", interpretation: "主观理解", relationship: "关系与姿态",
  perspective: "对对方视角及所知信息的推测", expectation: "期待与顾虑",
};
type Reference = {
  id: string; kind: keyof typeof labels; sourceIds: string[]; text: string;
  use: "actor" | "latent" | "pending" | "audit";
  basis: "authored" | "inferred";
  cues: string[];
};
type SocialLink = {
  entryId: string; facet: keyof typeof facets;
  recognition: "known" | "topic-only"; cues: string[];
};
export type Cif04Profile = { actorId: string; references: Reference[]; social: SocialLink[] };
type Query = Extract<ContextQuery, { scope: "actor" }>;
const invalid = (): never => { throw Error("cif04_profile_invalid"); };
const valid = (s: unknown, n: number) => typeof s === "string" && !!s.trim() && s.length <= n;
function exact(value: object, keys: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k))) invalid();
}
function cues(list: string[]) {
  if (!Array.isArray(list) || list.length > 16 || list.some(c => !valid(c, 64))) invalid();
}

/** Only the authorized projection belongs in the world configuration. Validate it again at mount. */
export function parseCif04(value: Json, actors: Actor[]): Map<string, Cif04Profile> {
  if (!Array.isArray(value) || !value.length || value.length > actors.length) return invalid();
  const result = new Map<string, Cif04Profile>();
  for (const p of value as Cif04Profile[]) {
    exact(p, ["actorId", "references", "social"]);
    const actor = actors.find(a => a.actorId === p.actorId) ?? invalid();
    if (result.has(p.actorId) || !Array.isArray(p.references) || p.references.length > 32 ||
        !Array.isArray(p.social) || p.social.length > 64) invalid();
    const sources = new Set(actor.sources.map(s => s.id));
    const ids = new Set(actor.entries.map(e => e.id));
    for (const ref of p.references) {
      exact(ref, ["id", "kind", "sourceIds", "text", "use", "basis", "cues"]);
      if (!valid(ref.id, 100) || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(ref.id) || ids.has("cif04." + ref.id) ||
          typeof ref.kind !== "string" || !Object.hasOwn(labels, ref.kind) || ref.use !== "actor" ||
          !["authored", "inferred"].includes(ref.basis) || !valid(ref.text, 1000) ||
          !Array.isArray(ref.sourceIds) || !ref.sourceIds.length || ref.sourceIds.length > 32 ||
          new Set(ref.sourceIds).size !== ref.sourceIds.length || ref.sourceIds.some(s => !sources.has(s))) invalid();
      ids.add("cif04." + ref.id);
      cues(ref.cues);
    }
    const links = new Set<string>();
    for (const link of p.social) {
      exact(link, ["entryId", "facet", "recognition", "cues"]);
      if (!actor.entries.some(e => e.id === link.entryId && e.kind === "social") ||
          links.has(link.entryId) || typeof link.facet !== "string" || !Object.hasOwn(facets, link.facet) ||
          !["known", "topic-only"].includes(link.recognition)) invalid();
      links.add(link.entryId);
      cues(link.cues);
      if (link.recognition === "topic-only" && !link.cues.length) invalid();
    }
    result.set(p.actorId, p);
  }
  return result;
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase();
const matches = (s: string, words: string[]) => words.some(w => s.includes(normalize(w)));

/** Selection precedes ranking. A visible ID alone cannot establish recognition. */
export function actorView(profile: Cif04Profile, q: Query, observer?: ReturnType<PerceptionV1["view"]>) {
  const topic = normalize(q.playerText);
  const location = normalize(q.location);
  const links = new Map(profile.social.map(link => [link.entryId, link]));
  const references: ContextFragment[] = profile.references
    .filter(r => !r.cues.length || matches(topic, r.cues) || matches(location, r.cues))
    .map(r => ({
      id: "cif04." + r.id, audience: { kind: "actor", actorId: profile.actorId }, revision: "1",
      // The daily-memory consumer ignores dynamic fragments. Style is never an experience.
      stability: "dynamic", required: false, priority: r.cues.length ? 65 : 55,
      text: labels[r.kind] + (r.basis === "inferred" ? "（建模推测，可能有误）" : "") + "：" + r.text,
    }));
  return {
    references,
    include(e: Entry) {
      if (e.kind !== "social") return true;
      const link = links.get(e.id);
      if (observer && e.targetId !== "player") {
        const recognized = observer.recognizes(e.targetId);
        return (recognized && q.visibleCharacterIds.includes(e.targetId)) ||
          matches(topic, [e.targetId, ...(link?.cues ?? [])]);
      }
      if (link?.recognition === "topic-only") return matches(topic, link.cues);
      return e.targetId === "player" || (link?.recognition === "known" && q.visibleCharacterIds.includes(e.targetId)) ||
        matches(topic, [e.targetId, ...(link?.cues ?? [])]);
    },
    label(e: Entry) {
      const link = links.get(e.id);
      const topicOnly = observer && e.kind === "social" && e.targetId !== "player"
        ? !observer.recognizes(e.targetId) : link?.recognition === "topic-only";
      return link ? facets[link.facet] + (topicOnly ? "（仅话题关联，未据此认出在场者）" : "") + "：" : "";
    },
  };
}
