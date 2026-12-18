import { object, type PluginModule } from "../../sdk/index.ts";
import { CONTEXT_ORDER_V1, RECALL_SCORER_V1, type ContextOrderV1 } from "../../sdk/services/context-order.ts";
import { normalizeTypedRequest, validateTypedResult, type TypedDecisionV1 } from "../../sdk/services/typed-decision.ts";
import type { GuardedDecisionV1 } from "../../sdk/services/decision-gateway.ts";
import { ModelError } from "../../sdk/services/model-error.ts";
import type { AllowEncoding } from "../../sdk/services/vector-recall.ts";

type Entry = Extract<Parameters<AllowEncoding>[1], { kind: "entry" }>;
export type RerankStatus = "ranked" | "fallback" | "limit" | "skipped";
export interface RerankBinding {
  allow: AllowEncoding;
  observe?: (status: RerankStatus) => void;
}

function entry(raw: string): Entry | undefined {
  const m = JSON.parse(raw);
  if (m?.memoryKind !== "entry" || typeof m.memoryId !== "string" || !m.memoryId.trim() ||
      !Number.isSafeInteger(m.day) || m.day < 1 || typeof m.content !== "string" || !m.content.trim() ||
      !Array.isArray(m.evidenceIds) || !m.evidenceIds.length || !m.evidenceIds.every((v: unknown) => typeof v === "string" && v)) return;
  return { kind: "entry", id: m.memoryId, day: m.day, text: m.content, evidenceIds: m.evidenceIds };
}

export function recallRequest(line: string, texts: readonly string[]) {
  const candidates = Object.fromEntries(texts.map((text, i) => ["m" + (i + 1), text]));
  return normalizeTypedRequest({
    state: { line, candidates },
    questions: Object.fromEntries(Object.keys(candidates).map(key => [key, {
      type: "score", instructions: "判断候选记忆 " + key + " 对理解当前话语 line 的帮助。按事件语义判断，不只看关键词。",
      criteria: ["不同事件，不能帮助理解", "背景相关，但无法解释所指", "直接解释当前所指的事件"],
    }])),
  });
}

// Compatibility path for a standalone scorer without queueing or accounting.
function standalone(scorer: TypedDecisionV1, settings: ReturnType<typeof object>): GuardedDecisionV1 {
  const { maxCalls, timeoutMs } = settings;
  if (typeof maxCalls !== "number" || !Number.isSafeInteger(maxCalls) || maxCalls < 1 ||
      typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 50000)
    throw Error("rerank_config_invalid");
  let calls = 0;
  return { async evaluate(request, signal) {
    if (calls >= maxCalls) throw new ModelError("decision_limit", false);
    const deadline = new AbortController();
    const combined = AbortSignal.any([deadline.signal, ...(signal ? [signal] : [])]);
    combined.throwIfAborted();
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    calls++;
    let abort!: () => void;
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(Error("rerank_stopped"));
      combined.addEventListener("abort", abort, { once: true });
    });
    try {
      const result = await Promise.race([stopped, scorer.evaluate(request, combined)]);
      combined.throwIfAborted();
      return result;
    } finally { clearTimeout(timer); combined.removeEventListener("abort", abort); }
  } };
}

/** No store or write capability. Only selected, explicitly exportable L1 slots can exchange places. */
export function memoryRerank({ allow, observe }: RerankBinding, managed = false): PluginModule {
  return { id: managed ? "memory-rerank-managed" : "memory-rerank", version: "1.0.0", inject: [RECALL_SCORER_V1], provides: [CONTEXT_ORDER_V1], apply(ctx, config) {
    if (typeof allow !== "function" || (managed && config !== null)) throw Error("rerank_config_invalid");
    const port = ctx.get(RECALL_SCORER_V1) as GuardedDecisionV1;
    const scorer = managed ? port : standalone(port, object(config));
    const shutdown = new AbortController();
    ctx.effect(() => () => shutdown.abort());
    function report(status: RerankStatus) {
      try { observe?.(status); } catch { /* Diagnostics never affect the decision. */ }
    }
    ctx.provide(CONTEXT_ORDER_V1, { async order(actor, line, fragments, signal) {
      const original = fragments.map((_, i) => i);
      const cancelled = () => signal?.aborted || shutdown.signal.aborted;
      if (cancelled()) throw Error("rerank_cancelled");
      const queryAllowed = () => allow(actor, { kind: "query", text: line }) === true;
      const permitted = (item: Entry) => allow(actor, { ...item, evidenceIds: [...item.evidenceIds] }) === true;
      try {
        if (!line.trim() || !queryAllowed()) { report("skipped"); return original; }
        const eligible: { slot: number; key: string; item: Entry }[] = [];
        for (let slot = 0; slot < fragments.length && eligible.length < 8; slot++) {
          const item = entry(fragments[slot]);
          if (item && permitted(item)) eligible.push({ slot, key: "m" + (eligible.length + 1), item });
        }
        if (eligible.length < 2) { report("skipped"); return original; }
        const request = recallRequest(line, eligible.map(e => e.item.text));
        const current = () => !cancelled() && queryAllowed() && eligible.every(e => permitted(e.item));
        const raw = await scorer.evaluate(request, signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal, current);
        if (cancelled()) throw Error("rerank_cancelled");
        const { answers } = validateTypedResult(request, raw);
        if (!queryAllowed() || !eligible.every(e => permitted(e.item))) { report("fallback"); return original; }
        const ranked = eligible.map(({ slot, key }) => {
          const answer = answers[key];
          if (answer.type !== "score") throw Error("rerank_invalid");
          return { slot, score: answer.score };
        }).sort((a, b) => b.score - a.score || a.slot - b.slot);
        const result = [...original];
        eligible.forEach(({ slot }, i) => { result[slot] = ranked[i].slot; });
        report("ranked");
        return result;
      } catch (error) {
        if (error instanceof ModelError && (error.code === "decision_limit" || error.code === "decision_budget")) {
          report("limit"); return original;
        }
        if (cancelled()) throw Error("rerank_cancelled");
        report("fallback");
        return original;
      }
    } } satisfies ContextOrderV1);
  } };
}
