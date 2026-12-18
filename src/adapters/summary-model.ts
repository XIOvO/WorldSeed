import type { WorldProfile } from "../sdk/index.ts";
import { DAILY_GENERATOR_V2, DAILY_MEMORY_V2 } from "../sdk/services/daily-memory.ts";
import { DAILY_GENERATOR_V3, DAILY_MEMORY_V3 } from "../sdk/services/event-consumers.ts";
import type { PiBinding } from "../plugins/decision-pi/index.ts";
import { attributedSummary, type SummaryGrant } from "../plugins/decision-pi/summary.ts";

export interface SummaryModel {
  binding: PiBinding;
  model: string;
  timeoutMs?: number;
  maxTokens?: number;
  retry?: boolean;
  allow?: SummaryGrant;
}

export function summaryGenerator(options: SummaryModel, format: "dialogue" | "events"): WorldProfile["plugins"][number] {
  const { binding, model, timeoutMs = 30000, maxTokens = 2048, retry = false, allow } = options;
  if (format !== "dialogue" && format !== "events") throw Error("summary_format_invalid");
  if (binding.mode === "remote" && typeof allow !== "function") throw Error("summary_grant_required");
  return {
    module: attributedSummary({ ...binding }, format === "events", retry, allow),
    config: { provider: binding.provider.id, mode: binding.mode, model, timeoutMs, maxTokens },
  };
}

/** Replace only a single-purpose generator at cold assembly. Leave dialogue and CIF review untouched. */
export function withSummaryModel<T extends WorldProfile>(base: T, options: SummaryModel): Omit<T, keyof WorldProfile> & WorldProfile {
  const providers = (key: string) => base.plugins.filter(p => p.module.provides.includes(key));
  const events = providers(DAILY_MEMORY_V3).length;
  const generators = [...providers(DAILY_GENERATOR_V2), ...providers(DAILY_GENERATOR_V3)];
  if (events + providers(DAILY_MEMORY_V2).length !== 1 || generators.length !== 1 ||
      generators[0].module.provides.length !== 1 ||
      !generators[0].module.provides.includes(events ? DAILY_GENERATOR_V3 : DAILY_GENERATOR_V2))
    throw Error("summary_profile_invalid");
  const next = summaryGenerator(options, events ? "events" : "dialogue");
  return { ...base, id: base.id + "-summary", plugins: base.plugins.map(p => p === generators[0] ? next : p) };
}
