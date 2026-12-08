import type { Json, PluginModule, WorldProfile } from "../sdk/index.ts";
import { evidenceCampus } from "./evidence-campus.ts";
import { dayClock } from "../plugins/day-clock/index.ts";
import { dailyMemoryStore } from "../plugins/daily-memory/index.ts";
import { COGNITION_SOURCE } from "../plugins/character-cif/index.ts";
import { modelRetry } from "../plugins/model-retry/index.ts";

export function dailyMemoryCampus(decision: { module: PluginModule; config: Json }, generator: { module: PluginModule; config: Json }): WorldProfile {
  return { id: "daily-memory-campus", plugins: [{ module: modelRetry, config: { maxRetries: 1, baseDelayMs: 1000 } }, ...evidenceCampus(decision).plugins, { module: dayClock, config: null }, generator, { module: dailyMemoryStore(COGNITION_SOURCE), config: { cognitionSource: COGNITION_SOURCE, actors: ["同桌", "班长", "管理员"] } }] };
}
