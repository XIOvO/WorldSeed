import type { PluginModule, WorldProfile } from "../../sdk/index.ts";
import {
  DECISION_PROVIDER_V1, DECISION_USAGE_V1, type DecisionCounters, type DecisionUsageV1, type GuardedDecisionV1,
} from "../../sdk/services/decision-gateway.ts";
import { ModelError } from "../../sdk/services/model-error.ts";
import {
  normalizeTypedRequest, validateTypedResult, type TypedDecisionRequest, type TypedDecisionResult, type TypedDecisionV1,
} from "../../sdk/services/typed-decision.ts";

export interface TaskPolicy {
  task: string;
  service: string;
  priority: number;
  timeoutMs: number;
  maxCalls?: number;
  budgetNanoUsd?: number;
  /** Explicit export policy. Checked on submission, at dispatch and before returning an answer. */
  allow(request: TypedDecisionRequest): boolean;
  requireCurrent?: boolean;
}
export interface Tariff {
  id: string;
  reserveNanoUsd: number;
  estimate(input: number, output: number, time: number): number;
}
export interface QueueOptions { concurrency: number; requestsPerMinute?: number }
interface WorkQueue {
  readonly size: number;
  readonly pending: number;
  add(run: () => Promise<TypedDecisionResult>, options: { priority: number; signal: AbortSignal }): Promise<TypedDecisionResult>;
}
export interface GatewaySettings extends QueueOptions {
  maxQueued: number;
  maxCalls: number;
  budgetNanoUsd: number;
  cooldownMs: number;
}

const counters = (): DecisionCounters => ({
  submitted: 0, dispatched: 0, succeeded: 0, failed: 0, cancelled: 0, timedOut: 0, rejected: 0,
  inputTokens: 0, outputTokens: 0, estimatedNanoUsd: 0, pendingNanoUsd: 0, uncertainNanoUsd: 0,
  queueMs: 0, totalMs: 0,
});
const committed = (c: DecisionCounters) => c.estimatedNanoUsd + c.pendingNanoUsd + c.uncertainNanoUsd;
const integer = (n: number, min = 1, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
const failure = (code: string) => new ModelError(code, false);
const safeCodes = new Set(["model_auth_failed", "model_quota_exhausted", "model_rate_limited", "model_unavailable",
  "model_timeout", "model_request_invalid", "typed_decision_network_failed", "typed_decision_response_invalid",
  "typed_decision_timeout", "typed_decision_cancelled", "typed_decision_request_invalid", "decision_denied",
  "decision_capacity", "decision_limit", "decision_budget", "decision_blocked", "decision_usage_invalid"]);

/** One queue and ledger per mount. Named ports bind task identity at assembly, never through request data. */
export function decisionGateway(
  tasks: readonly TaskPolicy[], settings: GatewaySettings, pricing: Tariff,
  createQueue: (options: QueueOptions) => WorkQueue,
): WorldProfile["plugins"][number] {
  const { maxQueued, maxCalls, budgetNanoUsd, cooldownMs, concurrency, requestsPerMinute } = settings;
  const { reserveNanoUsd: reserve, estimate, id: tariff } = pricing;
  const routes = tasks.map(t => ({ ...t, maxCalls: t.maxCalls ?? maxCalls, budgetNanoUsd: t.budgetNanoUsd ?? budgetNanoUsd,
    requireCurrent: t.requireCurrent ?? false }));
  if (!integer(concurrency, 1, 128) || !integer(maxQueued, 1, 4096) || !integer(maxCalls) || !integer(budgetNanoUsd) ||
      !integer(cooldownMs, 1, 300_000) || !integer(reserve) || !/^[a-zA-Z0-9._-]{1,96}$/.test(tariff) || typeof estimate !== "function" ||
      (requestsPerMinute !== undefined && !integer(requestsPerMinute, 1, 1_000_000)) ||
      !routes.length || new Set(routes.map(t => t.task)).size !== routes.length ||
      new Set(routes.map(t => t.service)).size !== routes.length || routes.some(t =>
        !/^[a-z][a-z0-9.-]{0,79}$/.test(t.task) || !/^world\.typed-decision(?:\.[a-z0-9-]+)*\.v1$/.test(t.service) ||
        [DECISION_PROVIDER_V1, DECISION_USAGE_V1].includes(t.service) || !integer(t.timeoutMs, 1, 50_000) ||
        !integer(t.priority, 0, 100) || !integer(t.maxCalls) || !integer(t.budgetNanoUsd) ||
        typeof t.allow !== "function" || typeof t.requireCurrent !== "boolean")) throw Error("decision_gateway_config_invalid");
  const config = {
    concurrency, maxQueued, maxCalls, budgetNanoUsd, cooldownMs, requestsPerMinute: requestsPerMinute ?? null, tariff, reserve,
    tasks: routes.map(({ task, service, priority, timeoutMs, maxCalls, budgetNanoUsd, requireCurrent }) =>
      ({ task, service, priority, timeoutMs, maxCalls, budgetNanoUsd, requireCurrent })),
  };
  const pin = JSON.stringify(config);
  const module: PluginModule = { id: "decision-gateway", version: "1.0.0", inject: [DECISION_PROVIDER_V1],
    provides: [DECISION_USAGE_V1, ...routes.map(t => t.service)], apply(ctx, supplied) {
      if (JSON.stringify(supplied) !== pin) throw Error("decision_gateway_config_invalid");
      const provider = ctx.get(DECISION_PROVIDER_V1) as TypedDecisionV1;
      const queue = createQueue({ concurrency, requestsPerMinute });
      const shutdown = new AbortController();
      ctx.effect(() => () => shutdown.abort());
      const total = counters(), records = new Map(routes.map(t => [t.task, counters()]));
      const lastErrors = new Map<string, string>();
      let lock: "auth" | "quota" | null = null, resumeAt = 0;
      const blocked = () => lock ?? (performance.now() < resumeAt ? "cooldown" as const : null);
      ctx.provide(DECISION_USAGE_V1, { snapshot: () => ({
        lastErrors: Object.fromEntries(lastErrors),
        total: { ...total }, tasks: Object.fromEntries([...records].map(([k, v]) => [k, { ...v }])),
        budgetNanoUsd, maxCalls, remainingNanoUsd: Math.max(0, budgetNanoUsd - committed(total)),
        running: queue.pending, waiting: queue.size, blocked: blocked(),
      }) } satisfies DecisionUsageV1);

      for (const route of routes) {
        const stats = records.get(route.task)!;
        function add(key: keyof DecisionCounters, value = 1) { total[key] += value; stats[key] += value; }
        function checkLimits() {
          if (blocked()) throw failure("decision_blocked");
          if (stats.dispatched >= route.maxCalls || total.dispatched >= maxCalls) throw failure("decision_limit");
          if (reserve > budgetNanoUsd - committed(total) || reserve > route.budgetNanoUsd - committed(stats))
            throw failure("decision_budget");
        }
        ctx.provide(route.service, { async evaluate(input, caller, current) {
          const start = performance.now(), deadline = new AbortController();
          const timer = setTimeout(() => deadline.abort(), route.timeoutMs);
          const signal = AbortSignal.any([shutdown.signal, deadline.signal, ...(caller ? [caller] : [])]);
          let sent = false, settled = false;
          const cancelled = () => shutdown.signal.aborted || caller?.aborted;
          function checkTime() {
            if (cancelled()) throw failure("typed_decision_cancelled");
            if (deadline.signal.aborted || performance.now() - start >= route.timeoutMs) throw failure("typed_decision_timeout");
          }
          add("submitted");
          try {
            checkTime();
            const request = normalizeTypedRequest(input);
            function authorize() {
              let allowed = false;
              try {
                allowed = (current ? current() === true : !route.requireCurrent) && route.allow(structuredClone(request)) === true;
              } catch { /* A broken grant must never enable export. */ }
              if (!allowed) throw failure("decision_denied");
            }
            authorize();
            checkLimits();
            if (queue.size >= maxQueued) throw failure("decision_capacity");
            const result = await queue.add(async () => {
              checkTime();
              authorize();
              checkTime();
              checkLimits();
              // Reserve synchronously. Never release an in-flight debit just because a caller stopped waiting.
              add("pendingNanoUsd", reserve);
              add("dispatched");
              add("queueMs", Math.round(performance.now() - start));
              sent = true;
              // Publish the circuit state and settle usage before p-queue can start the next task.
              let raw: TypedDecisionResult;
              try {
                raw = await provider.evaluate(structuredClone(request), signal);
              } catch (error) {
                if (!signal.aborted && error instanceof ModelError) {
                  if (error.code === "model_auth_failed") lock = "auth";
                  if (error.code === "model_quota_exhausted") lock = "quota";
                  if (error.code === "model_unavailable" || error.code === "model_rate_limited")
                    resumeAt = performance.now() + cooldownMs;
                }
                throw error;
              }
              // An uncooperative provider may resolve after the caller already booked an uncertain debit.
              if (signal.aborted) throw failure("typed_decision_cancelled");
              const validated = validateTypedResult(request, raw);
              const usage = validated.usage;
              if (usage) {
                if (!Number.isSafeInteger(total.inputTokens + usage.inputTokens) ||
                    !Number.isSafeInteger(total.outputTokens + usage.outputTokens)) throw failure("decision_usage_invalid");
                const cost = estimate(usage.inputTokens, usage.outputTokens, Date.now());
                if (!integer(cost, 0, reserve)) throw failure("decision_usage_invalid");
                add("inputTokens", usage.inputTokens);
                add("outputTokens", usage.outputTokens);
                add("estimatedNanoUsd", cost);
                add("pendingNanoUsd", -reserve);
                settled = true;
              }
              return validated;
            }, { priority: route.priority, signal });
            checkTime();
            authorize();
            add("succeeded");
            return result;
          } catch (error) {
            const code = cancelled() ? "typed_decision_cancelled" : deadline.signal.aborted ? "typed_decision_timeout" :
              error instanceof ModelError && safeCodes.has(error.code) ? error.code : "decision_unavailable";
            lastErrors.set(route.task, code);
            add(code === "typed_decision_cancelled" ? "cancelled" : code === "typed_decision_timeout" || code === "model_timeout"
              ? "timedOut" : sent ? "failed" : "rejected");
            throw failure(code);
          } finally {
            clearTimeout(timer);
            if (sent && !settled) { add("pendingNanoUsd", -reserve); add("uncertainNanoUsd", reserve); }
            add("totalMs", Math.round(performance.now() - start));
          }
        } } satisfies GuardedDecisionV1);
      }
    } };
  return { module, config };
}
