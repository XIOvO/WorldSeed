import type { Json, PluginModule } from "../../sdk/index.ts";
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
function buildRetrieval(version: string, base: typeof terms, aliases = false): PluginModule {
  return {
    id: "cognition-retrieval", version, inject: [], provides: [COGNITION_RETRIEVAL_V1], apply(ctx, config) {
      if (!aliases && config !== null) throw Error("cognition_retrieval_config_invalid");
      const tokenize = aliases ? withAliases(base, config) : base;
      const service: CognitionRetrievalV1 = { rank(query, documents, limit) {
        const q = tokenize(query.playerText), scene = tokenize([query.location, ...query.visibleCharacterIds.filter(id => id !== query.actorId)].join(" "));
        const rows = documents.map(d => ({ d, words: tokenize(d.text) }));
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
}

export const cognitionRetrieval = buildRetrieval("1.0.0", terms);

// Add word boundaries around kana without losing existing kana-only matches.
// Keep mixed identifiers such as 二年Ｆ組 intact after width normalization.
function japaneseTerms(text: string) {
  const words = terms(text);
  const runs = text.normalize("NFKC").toLowerCase().match(/[\p{Script=Han}\p{Script=Latin}\p{N}]+/gu) ?? [];
  for (const run of runs) {
    if (!/\p{Script=Han}/u.test(run)) continue;
    if (/^[\p{Script=Han}]+$/u.test(run)) {
      for (const token of terms(run)) words.add(token);
    } else words.add(run);
  }
  return words;
}

// Trusted, small public glossary. Match inside a sentence, never rewrite the observation
// or introduce a document. Only opaque keys participate in the existing ranking.
function withAliases(base: typeof terms, config: Json): typeof terms {
  if (!Array.isArray(config) || !config.length || config.length > 128) throw Error("cognition_alias_invalid");
  const seen = new Set<string>();
  const groups = config.map(row => {
    if (!Array.isArray(row) || !row.length || row.length > 8) throw Error("cognition_alias_invalid");
    return row.map(value => {
      if (typeof value !== "string") throw Error("cognition_alias_invalid");
      const word = value.normalize("NFKC").trim().toLowerCase();
      if (word.length < 2 || word.length > 64 || seen.has(word)) throw Error("cognition_alias_invalid");
      seen.add(word);
      return word;
    });
  });
  return text => {
    const words = base(text);
    const normalized = text.normalize("NFKC").toLowerCase();
    groups.forEach((group,i) => {
      if (group.some(word => normalized.includes(word))) words.add("alias:"+i);
    });
    return words;
  };
}

export const japaneseCognitionRetrieval = buildRetrieval("1.1.0", japaneseTerms);
export const bilingualCognitionRetrieval = buildRetrieval("1.2.0", japaneseTerms, true);
