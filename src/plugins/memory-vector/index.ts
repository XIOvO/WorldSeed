import type { PluginModule } from "../../sdk/index.ts";
import { EMBEDDING_V1, type EmbeddingV1 } from "../../sdk/services/embedding.ts";
import { DAILY_MEMORY_V2, type DailyMemoryV2 } from "../../sdk/services/daily-memory.ts";
import { DAILY_MEMORY_V3 } from "../../sdk/services/event-consumers.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../../sdk/services/day-clock.ts";
import type { CandidateSourceV1 } from "../../sdk/services/recall.ts";
import {
  VECTOR_RECALL_V1, VECTOR_SOURCE_V1, dateFilter, type AllowEncoding, type VectorEntry,
  type VectorHit, type VectorRecallV1, type VectorStore,
} from "../../sdk/services/vector-recall.ts";

interface Options {
  events: boolean;
  open: () => VectorStore;
  allow: AllowEncoding;
  timeoutMs: number;
}

type Prepared = {
  actor: string; text?: string; day?: number; entries: Map<string, VectorEntry>;
  hits: VectorHit[]; encoded: number; current: () => boolean;
};

async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let stop: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => reject(Error("vector_cancelled"));
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
  try { return await Promise.race([work, cancelled]); }
  finally { signal.removeEventListener("abort", stop!); }
}

export function memoryVector({ events, open, allow, timeoutMs }: Options): PluginModule {
  const memoryName = events ? DAILY_MEMORY_V3 : DAILY_MEMORY_V2;
  return {
    id: "memory-vector", version: "1.0.0", inject: [memoryName, DAY_CLOCK_V1, EMBEDDING_V1],
    provides: [VECTOR_SOURCE_V1, VECTOR_RECALL_V1],
    apply(ctx, config) {
      if (config !== null || typeof allow !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000)
        throw Error("vector_config_invalid");
      const encoder = ctx.get(EMBEDDING_V1) as EmbeddingV1;
      const memory = ctx.get(memoryName) as Pick<DailyMemoryV2, "read" | "actors">;
      const clock = ctx.get(DAY_CLOCK_V1) as DayClockV1;
      const shutdown = new AbortController();
      let index: VectorStore | undefined, active: Prepared | undefined;
      ctx.effect(() => () => { shutdown.abort(); index?.close(); });

      function snapshot(actor: string, today: number, day?: number) {
        if (!memory.actors().includes(actor)) throw Error("vector_actor_invalid");
        const entries: VectorEntry[] = [];
        for (const diary of memory.read(actor)) {
          if (diary.actorId !== actor || diary.day >= today) throw Error("vector_memory_invalid");
          if (day !== undefined && day !== diary.day) continue;
          for (const e of diary.entries) {
            if (allow(actor, { kind: "entry", id: e.id, day: diary.day, text: e.content, evidenceIds: [...e.evidenceIds] }) === true)
              entries.push({ id: e.id, day: diary.day, content: e.content, evidenceIds: [...e.evidenceIds] });
          }
        }
        return entries;
      }

      async function prepare(actor: string, text: string | undefined, rebuild: boolean, external?: AbortSignal): Promise<Prepared | undefined> {
        const timer = AbortSignal.timeout(timeoutMs);
        const signal = AbortSignal.any([timer, shutdown.signal, ...(external ? [external] : [])]);
        signal.throwIfAborted();
        const today = clock.day(), filter = text === undefined ? {} : dateFilter(text, today);
        const allowed = () => text === undefined || allow(actor, { kind: "query", text }) === true;
        if (!filter || filter.overview || !allowed()) return;
        const day = filter.day;
        const rows = snapshot(actor, today, day);
        const fingerprint = JSON.stringify(rows);
        const current = () => !signal.aborted && clock.day() === today && allowed() &&
          JSON.stringify(snapshot(actor, today, day)) === fingerprint;
        index ??= open();
        const result = await bounded(index.prepare({ actorId: actor, entries: rows, text, day, current, signal, rebuild }, encoder), signal);
        if (!current()) throw Error("vector_stale");
        return { actor, text, day, entries: new Map(rows.map(e => [e.id, e])), current, ...result };
      }

      const service: VectorRecallV1 = {
        async refresh(actor, rebuild = false, signal) {
          const result = await prepare(actor, undefined, rebuild, signal);
          return result!.encoded;
        },
        async withQuery(actor, text, build, signal) {
          let prepared: Prepared | undefined;
          try { prepared = await prepare(actor, text, false, signal); }
          catch { /* Optional index or provider unavailable. The lexical source remains independent. */ }
          if (signal?.aborted || shutdown.signal.aborted) throw Error("vector_cancelled");
          const previous = active;
          active = prepared;
          try { return build(); }
          finally { active = previous; }
        },
      };
      const source: CandidateSourceV1 = { rank(q, docs, limit) {
        const p = active;
        if (!p || q.actorId !== p.actor || q.text !== p.text || q.day !== p.day || q.overview) return [];
        try { if (!p.current()) return []; } catch { return []; }
        const byId = new Map(docs.map(d => [d.id, d]));
        return p.hits.filter(hit => {
          const e = p.entries.get(hit.id), d = byId.get(hit.id);
          return e && d?.kind === "entry" && e.day === d.day && e.content === d.content &&
            JSON.stringify(e.evidenceIds) === JSON.stringify(d.evidenceIds);
        }).slice(0, limit);
      } };
      ctx.provide(VECTOR_SOURCE_V1, source);
      ctx.provide(VECTOR_RECALL_V1, service);
    },
  };
}
