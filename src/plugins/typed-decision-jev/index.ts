import { object, type PluginModule } from "../../sdk/index.ts";
import { ModelError, classifyModelError } from "../../sdk/services/model-error.ts";
import { DECISION_PROVIDER_V1 } from "../../sdk/services/decision-gateway.ts";
import { RECALL_SCORER_V1 } from "../../sdk/services/context-order.ts";
import { TYPED_DECISION_V1, normalizeTypedRequest, validateTypedResult, type TypedDecisionV1 } from "../../sdk/services/typed-decision.ts";

const endpoints = { typesafe: "https://api.typesafe.ai/v1/systemone", jevmodel: "https://jevmodel.org/v1/systemone" } as const;
export interface JevBinding { supplier: keyof typeof endpoints; apiKey: string; transport?: typeof fetch; }
const invalid = () => new ModelError("typed_decision_response_invalid", false);
const rec = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw invalid();
  return v as Record<string, unknown>;
};
async function readBounded(response: Response): Promise<unknown> {
  const stream = response.body; if (!stream) throw invalid();
  const reader = stream.getReader(); const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, raw = "", complete = false;
  try {
    for (;;) { const chunk = await reader.read(); if (chunk.done) { complete = true; break; } size += chunk.value.byteLength; if (size > 64_000) throw invalid(); raw += decoder.decode(chunk.value, { stream: true }); }
    raw += decoder.decode(); return JSON.parse(raw);
  } catch { throw invalid(); } finally { if (!complete) void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

/** Explicit binding; no environment credential discovery, arbitrary endpoint or write service. */
export function jevTypedDecision(binding: JevBinding, purpose: "general" | "recall" | "provider" = "general"): PluginModule {
  const capability = purpose === "provider" ? DECISION_PROVIDER_V1 : purpose === "recall" ? RECALL_SCORER_V1 : TYPED_DECISION_V1;
  const { supplier, apiKey, transport = fetch } = binding;
  return { id: purpose === "general" ? "typed-decision-jev" : "typed-decision-jev-" + purpose, version: "1.0.0", inject: [], provides: [capability], apply(ctx, config) {
    const c = object(config), model = c.model, timeout = c.timeoutMs ?? 10_000;
    if (Object.keys(c).some(k => !["supplier","model","timeoutMs"].includes(k)) || !Object.hasOwn(endpoints,supplier) || c.supplier !== supplier || typeof apiKey !== "string" || !apiKey.trim() || /\s/.test(apiKey) || typeof model !== "string" || !/^jev-(?:latest|preview|\d+\.\d+\.\d+)$/.test(model) || typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 50_000) throw Error("typed_decision_jev_config_invalid");
    const shutdown = new AbortController(); ctx.effect(() => () => shutdown.abort());
    const service: TypedDecisionV1 = { async evaluate(input, signal) {
      if (shutdown.signal.aborted || signal?.aborted) throw new ModelError("typed_decision_cancelled", false);
      const request = normalizeTypedRequest(input);
      const questions = Object.fromEntries(Object.entries(request.questions).map(([n,q]) => [n, {...q,type:q.type === "boolean" ? "noul" : q.type}]));
      const deadline = new AbortController(), combined = AbortSignal.any([shutdown.signal,deadline.signal,...(signal ? [signal] : [])]);
      const timer = setTimeout(() => deadline.abort(),timeout);
      const cancellation = () => new ModelError(deadline.signal.aborted ? "typed_decision_timeout" : "typed_decision_cancelled",false);
      let onAbort!: () => void;
      try {
        const aborted = new Promise<never>((_,reject) => { onAbort = () => reject(cancellation()); combined.addEventListener("abort",onAbort,{once:true}); if (combined.aborted) onAbort(); });
        const attempt = async () => {
          const response = await transport(endpoints[supplier],{method:"POST",redirect:"error",headers:{authorization:`Bearer ${apiKey}`,"content-type":"application/json"},body:JSON.stringify({model,state:request.state,questions}),signal:combined}).catch(() => { throw new ModelError("typed_decision_network_failed",false); });
          if (!response.ok) { void response.body?.cancel().catch(()=>{}); throw response.status === 529 ? new ModelError("model_unavailable",true,529) : classifyModelError({status:response.status}); }
          const data = rec(await readBounded(response)), rawAnswers = rec(data.answers);
          if (/^jev-\d/.test(model) && data.model !== model) throw invalid();
          const answers = Object.fromEntries(Object.entries(rawAnswers).map(([n,v])=>{const a=rec(v); return [n,a.type === "noul" ? {type:"boolean",probability:a.noul} : a];}));
          const usage = rec(data.usage);
          return validateTypedResult(request,{model:data.model,answers,usage:{inputTokens:usage.input_tokens,outputTokens:usage.output_tokens}});
        };
        const result=await Promise.race([aborted,attempt()]); if (combined.aborted) throw cancellation(); return result;
      } catch(e) { if (combined.aborted) throw cancellation(); if (e instanceof ModelError) throw e; throw invalid(); }
      finally { clearTimeout(timer); combined.removeEventListener("abort",onAbort); }
    } };
    ctx.provide(capability,service);
  } };
}
