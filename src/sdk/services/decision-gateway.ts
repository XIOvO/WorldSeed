import type { TypedDecisionV1 } from "./typed-decision.ts";

/** Provider-side port. Business plugins inject a task-specific port instead. */
export const DECISION_PROVIDER_V1 = "world.typed-decision.provider.v1";
export const DECISION_USAGE_V1 = "world.typed-decision.usage.v1";

/** Re-check a local grant after queueing. This callback never enters the provider payload. */
export interface GuardedDecisionV1 {
  evaluate(...args: [...Parameters<TypedDecisionV1["evaluate"]>, current?: () => boolean]): ReturnType<TypedDecisionV1["evaluate"]>;
}
export interface DecisionCounters {
  submitted: number;
  dispatched: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  timedOut: number;
  rejected: number;
  inputTokens: number;
  outputTokens: number;
  estimatedNanoUsd: number;
  pendingNanoUsd: number;
  uncertainNanoUsd: number;
  queueMs: number;
  totalMs: number;
}
export interface DecisionUsageV1 {
  snapshot(): {
    total: DecisionCounters;
    tasks: Record<string, DecisionCounters>;
    lastErrors: Record<string, string>;
    budgetNanoUsd: number;
    maxCalls: number;
    remainingNanoUsd: number;
    waiting: number;
    running: number;
    blocked: "auth" | "quota" | "cooldown" | null;
  };
}
