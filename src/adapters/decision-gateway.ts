import PQueue from "p-queue";
import type { WorldProfile } from "../sdk/index.ts";
import { DECISION_PROVIDER_V1 } from "../sdk/services/decision-gateway.ts";
import { decisionGateway, type GatewaySettings, type TaskPolicy, type Tariff } from "../plugins/decision-gateway/index.ts";
import { jevTypedDecision, type JevBinding } from "../plugins/typed-decision-jev/index.ts";
import { globalJevTariff, model } from "./jev-pricing.ts";

type Entry = WorldProfile["plugins"][number];
export type Limits = Partial<GatewaySettings>;

/** Package boundary: external scheduling infrastructure is bound here, outside domain plugins. */
export function sharedDecisions(provider: Entry, tasks: readonly TaskPolicy[], tariff: Tariff, limits: Limits = {}): Entry[] {
  if (!provider.module.provides.includes(DECISION_PROVIDER_V1)) throw Error("decision_provider_required");
  return [provider, decisionGateway(tasks, {
    concurrency: 3, maxQueued: 16, maxCalls: 32, budgetNanoUsd: 100_000_000, cooldownMs: 5000, ...limits,
  }, tariff, ({ concurrency, requestsPerMinute }) => new PQueue({
    concurrency, ...(requestsPerMinute ? { interval: 60_000, intervalCap: requestsPerMinute, strict: true } : {}),
  }))];
}

export function jevDecisions(binding: JevBinding, tasks: readonly TaskPolicy[], limits?: Limits, tariff?: Tariff): Entry[] {
  if (binding.supplier !== "typesafe" && !tariff) throw Error("decision_tariff_required");
  const provider = {
    module: jevTypedDecision(binding, "provider"),
    config: { supplier: binding.supplier, model, timeoutMs: 50_000 },
  };
  return sharedDecisions(provider, tasks, tariff ?? globalJevTariff, limits);
}
