import type { ContextV1 } from "./context.ts";

/** Optional async rendering. The normal synchronous context remains available. */
export const ORDERED_CONTEXT_V1 = "world.ordered-context.v1";
export interface OrderedContextV1 {
  prepare(...args: Parameters<ContextV1["build"]>): (signal?: AbortSignal) => Promise<string>;
}

/** Permutations only, within one actor's already selected dynamic source. */
export const CONTEXT_ORDER_V1 = "world.context-order.v1";
export interface ContextOrderV1 {
  order(actor: string, text: string, fragments: readonly string[], signal?: AbortSignal): Promise<readonly number[]>;
}

/** Separate TypedDecisionV1 binding, independent of the player interpreter. */
export const RECALL_SCORER_V1 = "world.typed-decision.recall.v1";
