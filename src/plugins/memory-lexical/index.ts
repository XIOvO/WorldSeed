import type { PluginModule } from "../../sdk/index.ts";
import { LEXICAL_SOURCE_V1, type CandidateSourceV1 } from "../../sdk/services/recall.ts";

/** Unicode words and overlapping Han bigrams, intentionally independent of embeddings. */
function terms(text: string): Set<string> {
  const result = new Set<string>();
  for (const part of text.normalize("NFKC").toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu) ?? []) {
    if (/^\p{Script=Han}+$/u.test(part)) {
      const chars = Array.from(part);
      if (chars.length === 1) result.add(part);
      else for (let i = 1; i < chars.length; i++) result.add(chars[i - 1] + chars[i]);
    } else result.add(part);
  }
  return result;
}
export const memoryLexical: PluginModule = { id: "memory-lexical", version: "1.0.0", inject: [], provides: [LEXICAL_SOURCE_V1], apply(ctx, config) {
  if (config !== null) throw Error("lexical_config_invalid");
  const service: CandidateSourceV1 = { rank(query, documents, limit) {
    const q = terms(query.text), normalized = query.text.normalize("NFKC").toLowerCase(), scene = [query.location, ...query.visibleCharacterIds.filter(id => id !== query.actorId)].map(s => s.normalize("NFKC").toLowerCase());
    const rows = documents.map(d => ({ d, words: terms([d.content, ...d.cues].join(" ")) }));
    const df = new Map<string, number>();
    for (const { words } of rows) for (const t of q) if (words.has(t)) df.set(t, (df.get(t) ?? 0) + 1);
    const weight = (t: string) => 1 + Math.log((rows.length + 1) / ((df.get(t) ?? 0) + 1));
    const total = [...q].reduce((n, t) => n + weight(t), 0);
    return rows.map(({ d, words }) => {
      const lexical = total ? [...q].filter(t => words.has(t)).reduce((n, t) => n + weight(t), 0) / total : 0;
      const exactCue = d.cues.some(c => c.trim().length >= 2 && normalized.includes(c.normalize("NFKC").toLowerCase()));
      const sceneCue = d.cues.some(c => c.trim().length >= 2 && scene.includes(c.normalize("NFKC").toLowerCase()));
      return { id: d.id, relevance: Math.max(lexical, exactCue ? 0.65 : 0, sceneCue ? 0.35 : 0) };
    }).filter(x => x.relevance > 0).sort((a, b) => b.relevance - a.relevance || (a.id < b.id ? -1 : 1)).slice(0, limit);
  } };
  ctx.provide(LEXICAL_SOURCE_V1, service);
} };
