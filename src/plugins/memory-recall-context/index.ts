import type { PluginModule } from "../../sdk/index.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../../sdk/services/day-clock.ts";
import { RECALL_CONTEXT_V1, RETRIEVAL_V1, type RecallQuery, type RetrievalV1 } from "../../sdk/services/recall.ts";
import type { ContextFragment, ContextSourceV1 } from "../../sdk/services/context.ts";

/** Narrow deterministic interpretation of explicit logical dates; ambiguous dates stay unfiltered. */
function dateFilter(text: string, today: number): Pick<RecallQuery, "day" | "overview"> | null {
  const days = new Set<number>();
  for (const m of text.normalize("NFKC").matchAll(/第\s*(\d+)\s*[日天]/g)) days.add(Number(m[1]));
  for (const [word, offset] of [["今天", 0], ["昨天", 1], ["前天", 2]] as const) if (text.includes(word)) days.add(today - offset);
  if (days.size !== 1) return {};
  const day = [...days][0];
  if (!Number.isSafeInteger(day) || day < 1 || day > today) return null;
  return { day, overview: /发生了什么|做了什么|经历了什么|日记|回顾|总结|概览|过得怎么样/.test(text) };
}

export const memoryRecallContext: PluginModule = { id: "memory-recall-context", version: "1.0.0", inject: [RETRIEVAL_V1, DAY_CLOCK_V1], provides: [RECALL_CONTEXT_V1], apply(ctx, config) {
  if (config !== null) throw Error("recall_context_config_invalid");
  const retrieval = ctx.get(RETRIEVAL_V1) as RetrievalV1, clock = ctx.get(DAY_CLOCK_V1) as DayClockV1;
  const service: ContextSourceV1 = { read(q) {
    if (q.scope !== "actor") return [];
    const filter = dateFilter(q.playerText, clock.day());
    if (filter === null) return [];
    const hits = retrieval.recall({ actorId: q.actorId, text: q.playerText, location: q.location, visibleCharacterIds: q.visibleCharacterIds, ...filter });
    return hits.map<ContextFragment>((hit, i) => ({
      id: "recall-" + String(i).padStart(2, "0"), revision: "1", audience: { kind: "actor", actorId: q.actorId },
      stability: "dynamic", priority: hit.reason === "recent-evidence" ? 70 : Math.round(hit.activation * 90), required: false,
      text: JSON.stringify({ memoryKind: hit.document.kind, memoryId: hit.document.id, day: hit.document.day, content: hit.document.content, evidenceIds: hit.document.evidenceIds,
        interpretation: hit.document.kind === "evidence" ? "Unconsolidated perceived speech; a claim is not a confirmed fact." : "Subjective recollection, not a confirmed world fact." }),
    })).filter(f => f.text.length <= 16000);
  } };
  ctx.provide(RECALL_CONTEXT_V1, service);
} };
