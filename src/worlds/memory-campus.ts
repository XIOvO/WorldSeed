import type { Json, PluginModule, WorldProfile } from "../sdk/index.ts";
import { evidenceCampus } from "./evidence-campus.ts";
import { memoryStore } from "../plugins/memory/index.ts";
import { COGNITION_SOURCE } from "../plugins/character-cif/index.ts";
import { modelRetry } from "../plugins/model-retry/index.ts";

/** Independent profile; generator and decision provider may use separate models. */
export function memoryCampus(decision: { module: PluginModule; config: Json }, generator: { module: PluginModule; config: Json }, threshold = 3): WorldProfile {
  return { id: "memory-campus", plugins: [{ module: modelRetry, config: { maxRetries: 1, baseDelayMs: 1000 } }, ...evidenceCampus(decision).plugins, generator, { module: memoryStore(COGNITION_SOURCE), config: { cognitionSource: COGNITION_SOURCE, actors: ["同桌", "班长", "管理员"], threshold, maxEvents: 6 } }] };
}
