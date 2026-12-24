import type { Presentation } from "./hybrid.ts";
import { createModels, type AssistantMessage, type Provider } from "@earendil-works/pi-ai";
import type { Context } from "@deepseek-ai/cordis";
import { object, string, type Json } from "../../sdk/index.ts";
import { MODEL_RETRY_V1, ModelError, classifyModelError, type ModelRetryV1 } from "../../sdk/services/model-error.ts";

export interface PiAttempt {
  turns?:()=>{location:string;messages:{role:"user"|"assistant";content:string}[]};
  recall?: unknown[];
  systemPrompt: string;
  prompt: string;
  signal: AbortSignal;
  actorId?: string;
  authorize?: () => void;
}
export interface PiBinding {
  storyContext?:boolean;
  reference?:(actor:string,at:string,query:string,signal:AbortSignal,outcome:(id:string)=>string|undefined,active:(id:string)=>boolean,scenes:unknown)=>Promise<string>;
  protocol?: "json" | "hybrid";
  expressions?:(actor:string)=>readonly string[];
  onPresentation?: (actor:string, parts:readonly Presentation[],expression?:string)=>void;
  provider: Provider;
  mode: "offline" | "remote";
  apiKey?: string;
  temperature?: number;
  dispatch?: (request: PiAttempt, send: () => Promise<AssistantMessage>) => Promise<AssistantMessage>;
}

function cleanModelText(raw: string): string {
  // Strip leaked reasoning blocks (<think>...</think>) from OpenAI-compatible proxies
  let s = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  // Strip outer markdown code fence (```json ... ``` or ```xml ... ```)
  const fence = /^```(?:json|xml|text)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(s);
  if (fence) s = fence[1].trim();
  return s;
}

/** Shared Pi transport/JSON/error boundary; each caller owns its prompt and domain validation. */
export function createPiJsonCaller(ctx: Context, config: Json, binding: PiBinding, useRetry: boolean) {
  const policy = useRetry ? ctx.get(MODEL_RETRY_V1) as ModelRetryV1 : undefined;
  const client = createPiJsonClient(config, binding, policy);
  ctx.effect(() => client.close);
  return client.call;
}

/** The pre-world GM owns its short-lived client. Mounted users delegate cleanup to Cordis. */
export function createPiJsonClient(config: Json, binding: PiBinding, retry?: ModelRetryV1) {
  const { provider, mode, apiKey, temperature, dispatch } = binding, settings = object(config);
  if (temperature !== undefined && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) throw Error("pi_config_invalid");
  if (Object.keys(settings).some(k => !["provider", "model", "mode", "timeoutMs", "maxTokens"].includes(k))) throw Error("pi_config_invalid");
  if (string(settings.provider) !== provider.id || settings.mode !== mode || (mode !== "offline" && mode !== "remote")) throw Error("pi_binding_mismatch");
  if (mode === "remote" && (typeof apiKey !== "string" || !apiKey.trim())) throw Error("pi_explicit_key_required");
  if (mode === "offline" && apiKey !== undefined) throw Error("pi_config_invalid");
  const model = provider.getModels().find(m => m.id === string(settings.model) && m.provider === provider.id);
  if (!model) throw Error("pi_model_unavailable");
  const timeout = settings.timeoutMs ?? 30_000, limit = settings.maxTokens ?? 2048;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 180_000 || typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 16_384) throw Error("pi_config_invalid");
  const models = createModels({ authContext: { env: async () => undefined, fileExists: async () => false } });
  models.setProvider(provider);
  const shutdown = new AbortController();
  const close = () => { shutdown.abort(); models.clearProviders(); };
  const call = async <T>(systemPrompt: string, prompt: string, validate: (value: unknown) => T, signal?: AbortSignal,
    meta: Pick<PiAttempt, "authorize" | "actorId" | "recall" | "turns"> & {decode?:(raw:string)=>unknown} = {}): Promise<T> => {
    if (shutdown.signal.aborted || signal?.aborted) throw new ModelError("pi_cancelled", false);
    if (prompt.length > 180_000) throw Error("pi_input_too_large");
    const deadline = new AbortController();
    const combined = AbortSignal.any([shutdown.signal, deadline.signal, ...(signal ? [signal] : [])]);
    const timer = setTimeout(() => deadline.abort(), timeout);
    let onAbort!: () => void;
    try {
      const abort = new Promise<never>((_, reject) => {
        onAbort = () => reject(new ModelError(deadline.signal.aborted ? "pi_timeout" : "pi_cancelled", false));
        combined.addEventListener("abort", onAbort, { once: true });
        if (combined.aborted) onAbort();
      });
      const attempt = async (attemptSignal = combined) => {
        meta.authorize?.();
        if (attemptSignal.aborted) throw new ModelError("pi_cancelled", false);
        const send = () => models.completeSimple(model, {
          systemPrompt, messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
        }, { signal: attemptSignal, timeoutMs: timeout, maxRetries: 0, maxTokens: limit,
          ...(temperature === undefined ? {} : { temperature }),
          ...(apiKey === undefined ? {} : { apiKey }) }).catch(error => { throw classifyModelError(error); });
        const response = dispatch ? await dispatch({ systemPrompt, prompt, signal: attemptSignal, actorId: meta.actorId, authorize: meta.authorize,
          turns:meta.turns,...(meta.recall ? {recall:meta.recall} : {}) }, send) : await send();
        if (attemptSignal.aborted || response.stopReason === "aborted") throw new ModelError("pi_cancelled", false);
        if (response.stopReason === "error") {
          if (["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "content_filter", "refusal"].includes(response.rawStopReason ?? "")) throw new ModelError("model_content_blocked", false);
          throw classifyModelError(undefined, response.errorMessage);
        }
        if (response.stopReason !== "stop") throw new ModelError("pi_response_incomplete", false);
        if (response.content.some(part => part.type !== "text" && part.type !== "thinking")) throw new ModelError("pi_response_invalid", false);
        const raw = response.content.filter(part => part.type === "text").map(part => part.text).join("");
        const cleaned = cleanModelText(raw);
        if (!cleaned) throw new ModelError("pi_response_empty", true);
        if (cleaned.length > 32_000) throw new ModelError("pi_response_invalid", false);
        let value: unknown;
        try { value = meta.decode ? meta.decode(cleaned) : JSON.parse(cleaned); } catch { throw new ModelError("pi_response_invalid", true); }
        return validate(value);
      };
      return await Promise.race([abort, retry ? retry.run(attempt, combined) : attempt()]);
    } catch (error) {
      if (combined.aborted) throw new ModelError(deadline.signal.aborted ? "pi_timeout" : "pi_cancelled", false);
      if (error instanceof ModelError) throw error;
      throw classifyModelError(error);
    } finally { clearTimeout(timer); combined.removeEventListener("abort", onAbort); }
  };
  return { call, close };
}
