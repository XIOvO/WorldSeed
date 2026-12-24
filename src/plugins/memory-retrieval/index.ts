import { object, type PluginModule } from "../../sdk/index.ts";
import { DAILY_MEMORY_V2, type DailyMemoryV2 } from "../../sdk/services/daily-memory.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../../sdk/services/day-clock.ts";
import {DAILY_MEMORY_V3,PENDING_MEMORY_V2,type EventDailyMemory,type EventPendingMemory} from "../../sdk/services/event-consumers.ts";
import { PENDING_MEMORY_V1, RETRIEVAL_V1, type PendingMemoryV1, type CandidateSourceV1, type RecallDocument, type ActivatedMemory, type RetrievalV1 } from "../../sdk/services/recall.ts";

const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const bounded = (v: unknown, lo: number, hi: number): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw Error("retrieval_config_invalid");
  return v;
};
type Expand = (docs:readonly RecallDocument[], scores:ReadonlyMap<string,number>) =>
  readonly {id:string; relevance:number}[];
export function memoryRetrieval(sourceNames: readonly string[],events=false,expand?:Expand): PluginModule {
  const names = [...sourceNames];
  return { id: "memory-retrieval", version: events?"2.0.0":"1.0.0", inject: [events?DAILY_MEMORY_V3:DAILY_MEMORY_V2, DAY_CLOCK_V1, events?PENDING_MEMORY_V2:PENDING_MEMORY_V1, ...names], provides: [RETRIEVAL_V1], apply(ctx, config) {
    const settings = object(config);
    if (!names.length || names.length > 8 || new Set(names).size !== names.length || names.some(n => !/^world\.memory-candidate\.[a-z0-9-]+\.v1$/.test(n)) || JSON.stringify(settings.sources) !== JSON.stringify(names)) throw Error("retrieval_config_invalid");
    const max = bounded(settings.maxResults ?? 6, 1, 16), recent = bounded(settings.recentEvidence ?? 2, 0, max), chars = bounded(settings.maxChars ?? 8000, 500, 24000);
    const memory = ctx.get(events?DAILY_MEMORY_V3:DAILY_MEMORY_V2) as DailyMemoryV2|EventDailyMemory, clock = ctx.get(DAY_CLOCK_V1) as DayClockV1, pending = ctx.get(events?PENDING_MEMORY_V2:PENDING_MEMORY_V1) as PendingMemoryV1|EventPendingMemory;
    const sources = names.map(n => ctx.get(n) as CandidateSourceV1);
    const service: RetrievalV1 = { recall(q) {
      if (typeof q.actorId !== "string" || !q.actorId.trim() || q.actorId.length > 160 || typeof q.text !== "string" || q.text.length > 4000 || typeof q.location !== "string" || q.location.length > 160 || !Array.isArray(q.visibleCharacterIds) || q.visibleCharacterIds.length > 32 || q.visibleCharacterIds.some(id => typeof id !== "string" || id.length > 160) || (q.day !== undefined && (!Number.isSafeInteger(q.day) || q.day < 1)) || (q.overview !== undefined && typeof q.overview !== "boolean")) throw Error("recall_query_invalid");
      if (!memory.actors().includes(q.actorId)) return [];
      const today = clock.day(), docs: RecallDocument[] = [], raw = pending.read(q.actorId);
      for (const d of memory.read(q.actorId)) {
        if (d.actorId !== q.actorId || d.day >= today) throw Error("recall_source_invalid");
        if (q.day !== undefined && d.day !== q.day) continue;
        if (q.overview && q.day !== undefined && d.summary.trim()) {
          docs.push({ id: JSON.stringify(["diary", q.actorId, d.day]), kind: "diary", day: d.day, content: d.summary, cues: [], importance: 0.5, evidenceIds: [...new Set(d.entries.flatMap(e => e.evidenceIds))] });
        } else for (const e of d.entries) docs.push({ id: e.id, kind: "entry", day: d.day, content: e.content, importance: e.importance, cues: [...e.cues], evidenceIds: [...e.evidenceIds] });
      }
      for (const e of raw.evidence) {
        const event="audience" in e;
        if (event?!e.audience.includes(q.actorId):e.recipientId !== q.actorId) throw Error("recall_source_invalid");
        const day=event?e.time?.day??null:raw.day;
        if (q.day !== undefined && day !== q.day) continue;
        docs.push({ id: JSON.stringify(["evidence", e.id]), kind: "evidence", day, content: event?JSON.stringify({sourceType:e.sourceType,payload:e.payload,time:e.time,location:e.location,participants:e.participants}):JSON.stringify({ speaker: e.speaker, utterance: e.text, location: e.location }), importance: 0.5, cues: [], evidenceIds: [e.id], sourceSequence: e.sourceSequence });
      }
      const byId = new Map(docs.map(d => [d.id, d]));
      if (byId.size !== docs.length) throw Error("recall_source_invalid");
      const matches = new Map<string, number>();
      for (const source of sources) {
        const hits = source.rank(structuredClone(q), structuredClone(docs), 40);
        if (!Array.isArray(hits) || hits.length > 40) throw Error("recall_candidate_invalid");
        for (const hit of hits) {
          if (!hit || !byId.has(hit.id) || !Number.isFinite(hit.relevance) || hit.relevance < 0 || hit.relevance > 1) throw Error("recall_candidate_invalid");
          matches.set(hit.id, Math.max(matches.get(hit.id) ?? 0, hit.relevance));
        }
      }
      const queryText = q.text.normalize("NFKC").toLowerCase(), scene = [q.location, ...q.visibleCharacterIds.filter(id => id !== q.actorId)].join(" ").normalize("NFKC").toLowerCase();
      const score = (d: RecallDocument, relevance: number) => {
        const cue = d.cues.some(c => c.trim().length >= 2 && (queryText.includes(c.normalize("NFKC").toLowerCase()) || scene.includes(c.normalize("NFKC").toLowerCase()))) ? 1 : 0;
        const recency = d.day === null ? 0 : 1 / (1 + Math.max(0, today - d.day) / 7);
        return 0.7 * relevance + 0.15 * d.importance + 0.1 * recency + 0.05 * cue;
      };
      const ranked: ActivatedMemory[] = [];
      for (const d of docs) {
        const relevance = matches.get(d.id) ?? 0;
        if (d.kind === "diary" || relevance >= 0.12) ranked.push({ document: d, relevance, activation: score(d, d.kind === "diary" ? 1 : relevance), reason: d.kind === "diary" ? "date-overview" : "matched" });
      }
      ranked.sort((a, b) => b.activation - a.activation || order(a.document.id, b.document.id));
      const fallback = docs.filter(d => d.kind === "evidence").sort((a, b) => b.sourceSequence! - a.sourceSequence! || order(a.id, b.id)).slice(0, recent);
      const selected: ActivatedMemory[] = [], ids = new Set<string>(), seen = new Set<string>(); let left = chars;
      const add = (a: ActivatedMemory) => {
        const d = a.document, key = JSON.stringify([d.kind, d.day, d.content.normalize("NFKC").trim()]);
        const cost = JSON.stringify(d).length;
        if (selected.length >= max || ids.has(d.id) || seen.has(key) || cost > left) return;
        selected.push(a); ids.add(d.id); seen.add(key); left -= cost;
      };
      // Reserve a small recent evidence lane; it is not a semantic match.
      if (q.day === undefined || q.day === today) for (const d of fallback) add({ document: d, relevance: matches.get(d.id) ?? 0, activation: score(d, matches.get(d.id) ?? 0), reason: "recent-evidence" });
      for (const a of ranked) add(a);
      // Only fill remaining capacity after direct matches and recent evidence.
      if (expand && !q.overview && selected.length && selected.length<max && left>0) {
        const seeds = new Map(selected.map(a=>[a.document.id,a.relevance]));
        for (const hit of expand(docs,seeds)) {
          const d=byId.get(hit.id);
          if (d?.kind!=="entry" || !Number.isFinite(hit.relevance) ||
              hit.relevance<0 || hit.relevance>1) throw Error("recall_candidate_invalid");
          if (hit.relevance>=0.12) add({document:d,relevance:hit.relevance,activation:score(d,hit.relevance),reason:"matched"});
        }
      }
      return selected.sort((a, b) => b.activation - a.activation || order(a.document.id, b.document.id));
    } };
    ctx.provide(RETRIEVAL_V1, service);
  } };
}
