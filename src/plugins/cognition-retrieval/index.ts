import type { PluginModule } from "../../sdk/index.ts";
import { COGNITION_RETRIEVAL_V1, type CognitionRetrievalV1 } from "../../sdk/services/cognition-retrieval.ts";

function terms(text: string): Set<string> {
  const words = new Set<string>();
  for (const part of text.normalize("NFKC").toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu) ?? []) {
    const chars = Array.from(part);
    if (/^\p{Script=Han}+$/u.test(part) && chars.length > 1) {
      for (let i = 1; i < chars.length; i++) words.add(chars[i - 1] + chars[i]);
    } else words.add(part);
  }
  return words;
}

/** Current beliefs and relationships receive a background lane; specific knowledge is cue-driven. */
export const cognitionRetrieval: PluginModule = {
  id: "cognition-retrieval", version: "1.0.0", inject: [], provides: [COGNITION_RETRIEVAL_V1], apply(ctx, config) {
    if (config !== null) throw Error("cognition_retrieval_config_invalid");
    const service: CognitionRetrievalV1 = { rank(query, documents, limit) {
      const q = terms(query.playerText), scene = terms([query.location, ...query.visibleCharacterIds.filter(id => id !== query.actorId)].join(" "));
      const rows = documents.map(d => ({ d, words: terms(d.text) }));
      const df = new Map<string, number>();
      for (const { words } of rows) for (const t of q) if (words.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
      const weight = (t: string) => 1 + Math.log((rows.length + 1) / ((df.get(t) ?? 0) + 1));
      const total = [...q].reduce((n, t) => n + weight(t), 0);
      return rows.map(({ d, words }) => {
        const lexical = total ? [...q].filter(t => words.has(t)).reduce((n, t) => n + weight(t), 0) / total : 0;
        const background = d.kind === "belief" || d.kind === "social" ? 0.25 : 0;
        const present = d.targetId === "player" || (d.targetId !== undefined && query.visibleCharacterIds.includes(d.targetId));
        const sceneMatch = [...scene].some(t => words.has(t));
        const score = Math.min(1, Math.max(lexical, background, present ? 0.55 : 0, sceneMatch ? 0.15 : 0));
        return { id: d.id, score };
      }).filter(h => h.score > 0).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, limit);
    } };
    ctx.provide(COGNITION_RETRIEVAL_V1, service);
  },
};
