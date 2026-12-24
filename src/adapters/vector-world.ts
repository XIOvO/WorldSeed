import { object, type WorldProfile } from "../sdk/index.ts";
import { LEXICAL_SOURCE_V1, RETRIEVAL_V1 } from "../sdk/services/recall.ts";
import { DAILY_MEMORY_V3 } from "../sdk/services/event-consumers.ts";
import { EMBEDDING_V1 } from "../sdk/services/embedding.ts";
import { VECTOR_RECALL_V1, VECTOR_SOURCE_V1, type AllowEncoding } from "../sdk/services/vector-recall.ts";
import { memoryRetrieval } from "../plugins/memory-retrieval/index.ts";
import { memoryVector } from "../plugins/memory-vector/index.ts";
import { openVectorIndex, type IndexOptions } from "./vector-index.ts";
import { graphExpansion } from "./graph-recall.ts";

type Entry = WorldProfile["plugins"][number];
export interface VectorOptions extends IndexOptions {
  graph?: boolean;
  embedding: Entry;
  allow: AllowEncoding;
  timeoutMs?: number;
}

/** Bind once per saved branch. Use only on a fresh, explicitly enabled profile. */
export function withVectorRecall(base: WorldProfile, options: VectorOptions): WorldProfile {
  const { embedding, allow, timeoutMs = 5000, graph = process.env.WORLDSEED_GRAPH_RECALL === "1", ...index } = options;
  const target = base.plugins.find(p => p.module.provides.includes(RETRIEVAL_V1));
  if (!target || target.module.id !== "memory-retrieval" || !embedding.module.provides.includes(EMBEDDING_V1) ||
      !base.plugins.some(p => p.module.inject.includes(VECTOR_RECALL_V1))) throw Error("vector_profile_invalid");
  const settings = object(target.config);
  if (!Array.isArray(settings.sources) || !settings.sources.includes(LEXICAL_SOURCE_V1) ||
      settings.sources.some(s => typeof s !== "string") || settings.sources.includes(VECTOR_SOURCE_V1))
    throw Error("vector_sources_invalid");
  const events = target.module.inject.includes(DAILY_MEMORY_V3);
  const sources = [...settings.sources as string[], VECTOR_SOURCE_V1];
  const source = memoryVector({ events, allow, timeoutMs, open: () => openVectorIndex(index) });
  const plugins = base.plugins.flatMap<Entry>(p => p !== target ? [p] : [
    embedding, { module: source, config: null },
    { module: memoryRetrieval(sources, events, graph ? graphExpansion() : undefined), config: { ...settings, sources } },
  ]);
  return { ...base, id: base.id + "-vector", plugins };
}
