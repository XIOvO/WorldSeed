import { object, type WorldProfile } from "../sdk/index.ts";
import { CONTEXT_V1, type ContextSourceBinding } from "../sdk/services/context.ts";
import { ORDERED_CONTEXT_V1, RECALL_SCORER_V1 } from "../sdk/services/context-order.ts";
import { PERCEPTION_V1 } from "../sdk/services/perception.ts";
import { RECALL_CONTEXT_V1 } from "../sdk/services/recall.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import { memoryRerank, type RerankBinding } from "../plugins/memory-rerank/index.ts";
import { TYPED_DECISION_V1, type TypedDecisionRequest } from "../sdk/services/typed-decision.ts";
import { jevDecisions, type Limits } from "./decision-gateway.ts";
import type { TaskPolicy, Tariff } from "../plugins/decision-gateway/index.ts";
import type { JevBinding } from "../plugins/typed-decision-jev/index.ts";

type Entry = WorldProfile["plugins"][number];
interface Options extends RerankBinding { maxCalls?: number; timeoutMs?: number }

/** Cold composition for worlds already using actor-scoped recall. No implicit remote provider. */
export function withMemoryRerank(base: WorldProfile, scorer: Entry, options: Options): WorldProfile {
  if (!scorer.module.provides.includes(RECALL_SCORER_V1)) throw Error("rerank_profile_invalid");
  return install(base, options, scorer);
}

function install(base: WorldProfile, options: Options, scorer?: Entry): WorldProfile {
  const target = base.plugins.find(p => p.module.provides.includes(CONTEXT_V1));
  if (!target || target.module.id !== "context-builder" || !target.module.inject.includes(RECALL_CONTEXT_V1) ||
      !base.plugins.some(p => p.module.inject.includes(ORDERED_CONTEXT_V1)))
    throw Error("rerank_profile_invalid");
  const sources = object(target.config).sources;
  if (!Array.isArray(sources)) throw Error("rerank_sources_invalid");
  const bindings = sources.map<ContextSourceBinding>(value => {
    const { service, scope } = object(value);
    if (typeof service !== "string" || !target.module.inject.includes(service) || (scope !== "actor" && scope !== "public"))
      throw Error("rerank_sources_invalid");
    return { service, scope };
  });
  const builder = contextBuilder(bindings, target.module.inject.includes(PERCEPTION_V1), RECALL_CONTEXT_V1);
  const { maxCalls = 32, timeoutMs = 1500 } = options;
  const plugins = base.plugins.flatMap<Entry>(p => p !== target ? [p] : [
    ...(scorer ? [scorer] : []),
    { module: memoryRerank(options, !scorer), config: scorer ? { maxCalls, timeoutMs } : null },
    { module: builder, config: target.config },
  ]);
  return { ...base, id: base.id + "-rerank", plugins };
}

export function withJevRerank(base: WorldProfile, binding: JevBinding, options: Options): WorldProfile {
  return withJevDecisions(base, binding, { memory: options, limits: { maxCalls: options.maxCalls ?? 32 } });
}

interface SharedOptions {
  memory?: Options & { budgetNanoUsd?: number };
  intent?: {
    /** Require the exact existing module if replacing a preconfigured interpreter backend. */
    replace?: Entry["module"];
    allow(request: TypedDecisionRequest): boolean;
    maxCalls?: number;
    timeoutMs?: number;
    budgetNanoUsd?: number;
  };
  /** Additional independent named consumers, for example a GM or background review plugin. */
  extraTasks?: readonly TaskPolicy[];
  limits?: Limits;
  tariff?: Tariff;
}

/** Explicit opt-in per consumer. Never redirect another module's existing calls implicitly. */
export function withJevDecisions(base: WorldProfile, binding: JevBinding, options: SharedOptions): WorldProfile {
  const { memory, intent, limits, tariff } = options;
  const routes: TaskPolicy[] = [];
  let world = base;
  if (intent) {
    const existing = world.plugins.filter(p => p.module.provides.includes(TYPED_DECISION_V1));
    if (existing.length > 1 || existing[0]?.module !== intent.replace ||
        (intent.replace && intent.replace.provides.length !== 1) ||
        !world.plugins.some(p => p.module.inject.includes(TYPED_DECISION_V1))) throw Error("decision_intent_profile_invalid");
    world = { ...world, plugins: world.plugins.filter(p => p !== existing[0]) };
    routes.push({ task: "player.intent", service: TYPED_DECISION_V1, priority: 90, timeoutMs: intent.timeoutMs ?? 3000,
      maxCalls: intent.maxCalls, budgetNanoUsd: intent.budgetNanoUsd, allow: intent.allow });
  }
  if (memory) {
    world = install(world, memory);
    routes.push({ task: "memory.rerank", service: RECALL_SCORER_V1, priority: 80, timeoutMs: memory.timeoutMs ?? 1500,
      maxCalls: memory.maxCalls, budgetNanoUsd: memory.budgetNanoUsd, requireCurrent: true, allow: () => true });
  }
  for (const route of options.extraTasks ?? []) {
    if ([TYPED_DECISION_V1, RECALL_SCORER_V1].includes(route.service) ||
        !world.plugins.some(p => p.module.inject.includes(route.service))) throw Error("decision_task_profile_invalid");
    routes.push(route);
  }
  return { ...world, id: world.id + "-managed", plugins: [...jevDecisions(binding, routes, limits, tariff), ...world.plugins] };
}
