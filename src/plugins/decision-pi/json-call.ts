import { createModels, type Provider } from "@earendil-works/pi-ai";
import type { Context } from "@deepseek-ai/cordis";
import { object, string, type Json } from "../../sdk/index.ts";
import { MODEL_RETRY_V1, ModelError, classifyModelError, type ModelRetryV1 } from "../../sdk/services/model-error.ts";

export interface PiBinding { provider: Provider; mode: "offline" | "remote"; apiKey?: string; }

/** Shared Pi transport/JSON/error boundary; each caller owns its prompt and domain validation. */
export function createPiJsonCaller(ctx: Context, config: Json, binding: PiBinding, useRetry: boolean) {
  const { provider, mode, apiKey } = binding, settings = object(config);
  if (Object.keys(settings).some(k => !["provider", "model", "mode", "timeoutMs", "maxTokens"].includes(k))) throw Error("pi_config_invalid");
  if (string(settings.provider) !== provider.id || settings.mode !== mode || (mode !== "offline" && mode !== "remote")) throw Error("pi_binding_mismatch");
  if (mode === "remote" && (typeof apiKey !== "string" || !apiKey.trim())) throw Error("pi_explicit_key_required");
  if (mode === "offline" && apiKey !== undefined) throw Error("pi_config_invalid");
  const model = provider.getModels().find(m => m.id === string(settings.model) && m.provider === provider.id);
  if (!model) throw Error("pi_model_unavailable");
  const timeout = settings.timeoutMs ?? 30_000, limit = settings.maxTokens ?? 2048;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 50_000 || typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 4096) throw Error("pi_config_invalid");
  const models = createModels({ authContext: { env: async () => undefined, fileExists: async () => false } });
  const retry = useRetry ? ctx.get(MODEL_RETRY_V1) as ModelRetryV1 : undefined;
  models.setProvider(provider);
  const shutdown = new AbortController();
  ctx.effect(() => () => { shutdown.abort(); models.clearProviders(); });
  return async function call<T>(systemPrompt: string, prompt: string, validate: (value: unknown) => T, signal?: AbortSignal): Promise<T> {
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
        if (attemptSignal.aborted) throw new ModelError("pi_cancelled", false);
        const response = await models.completeSimple(model, { systemPrompt, messages: [{ role: "user", content: prompt, timestamp: Date.now() }] }, { signal: attemptSignal, timeoutMs: timeout, maxRetries: 0, maxTokens: limit, ...(apiKey === undefined ? {} : { apiKey }) }).catch(error => { throw classifyModelError(error); });
        if (attemptSignal.aborted || response.stopReason === "aborted") throw new ModelError("pi_cancelled", false);
        if (response.stopReason === "error") {
          if (["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "content_filter", "refusal"].includes(response.rawStopReason ?? "")) throw new ModelError("model_content_blocked", false);
          throw classifyModelError(undefined, response.errorMessage);
        }
        if (response.stopReason !== "stop") throw new ModelError("pi_response_incomplete", false);
        if (response.content.some(part => part.type !== "text" && part.type !== "thinking")) throw new ModelError("pi_response_invalid", false);
        const raw = response.content.filter(part => part.type === "text").map(part => part.text).join("");
        if (!raw.trim()) throw new ModelError("pi_response_empty", true);
        if (raw.length > 32_000) throw new ModelError("pi_response_invalid", false);
        let value: unknown;
        try { value = JSON.parse(raw); } catch { throw new ModelError("pi_response_invalid", true); }
        return validate(value);
      };
      return await Promise.race([abort, retry ? retry.run(attempt, combined) : attempt()]);
    } catch (error) {
      if (combined.aborted) throw new ModelError(deadline.signal.aborted ? "pi_timeout" : "pi_cancelled", false);
      if (error instanceof ModelError) throw error;
      throw classifyModelError(error);
    } finally { clearTimeout(timer); combined.removeEventListener("abort", onAbort); }
  };
}
