import type { Json, PluginModule, WorldProfile } from "../sdk/index.ts";
import type { ContextSourceBinding } from "../sdk/services/context.ts";
import { LEXICAL_SOURCE_V1, RECALL_CONTEXT_V1 } from "../sdk/services/recall.ts";
import { dailyMemoryCampus } from "./daily-memory-campus.ts";
import { dailyMemoryStore } from "../plugins/daily-memory/index.ts";
import { COGNITION_SOURCE } from "../plugins/character-cif/index.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import { memoryLexical } from "../plugins/memory-lexical/index.ts";
import { memoryRetrieval } from "../plugins/memory-retrieval/index.ts";
import { memoryRecallContext } from "../plugins/memory-recall-context/index.ts";

/** New compatible composition; no pin change to the older memory campus. */
export function recallCampus(decision: { module: PluginModule; config: Json }, generator: { module: PluginModule; config: Json }, lexical: PluginModule = memoryLexical): WorldProfile {
  const base = dailyMemoryCampus(decision, generator);
  const turn = base.plugins.find(p => p.module.id === "turn-coordinator")!;
  const sources: ContextSourceBinding[] = [{ service: COGNITION_SOURCE, scope: "actor" }, { service: RECALL_CONTEXT_V1, scope: "actor" }];
  const core = base.plugins.filter(p => p.module.id !== "context-builder" && p.module !== decision.module && p !== turn).map(p => p.module.id === "daily-memory" ? { ...p, module: dailyMemoryStore(COGNITION_SOURCE, true) } : p);
  return { id: "recall-campus", plugins: [...core, { module: lexical, config: null }, { module: memoryRetrieval([LEXICAL_SOURCE_V1]), config: { sources: [LEXICAL_SOURCE_V1], maxResults: 6, recentEvidence: 2, maxChars: 12000 } }, { module: memoryRecallContext, config: null }, { module: contextBuilder(sources), config: { sources: sources.map(s => ({ ...s })) } }, decision, turn] };
}
