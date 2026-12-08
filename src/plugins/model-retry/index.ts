import { object, type PluginModule } from "../../sdk/index.ts";
import { MODEL_RETRY_V1, ModelError, type ModelRetryV1 } from "../../sdk/services/model-error.ts";

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new ModelError("pi_cancelled", false)); return; }
    const done = () => { signal?.removeEventListener("abort", abort); resolve(); };
    const timer = setTimeout(done, ms);
    const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(new ModelError("pi_cancelled", false)); };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** Single opt-in retry owner. It never builds prompts, runs tools or writes world state. */
export const modelRetry: PluginModule = { id: "model-retry", version: "1.0.0", inject: [], provides: [MODEL_RETRY_V1], apply(ctx, config) {
  const settings = object(config), retries = settings.maxRetries ?? 1, base = settings.baseDelayMs ?? 1000;
  if (Object.keys(settings).some(k => !["maxRetries", "baseDelayMs"].includes(k)) || typeof retries !== "number" || !Number.isInteger(retries) || retries < 0 || retries > 2 || typeof base !== "number" || !Number.isInteger(base) || base < 0 || base > 5000) throw Error("model_retry_config_invalid");
  const shutdown = new AbortController();
  ctx.effect(() => () => shutdown.abort());
  const service: ModelRetryV1 = { async run<T>(attempt: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal) {
    const combined = signal ? AbortSignal.any([shutdown.signal, signal]) : shutdown.signal;
    for (let retry = 0; ; retry++) {
      if (combined.aborted) throw new ModelError("pi_cancelled", false);
      try {
        const result = await attempt(combined);
        if (combined.aborted) throw new ModelError("pi_cancelled", false);
        return result;
      } catch (error) {
        if (combined.aborted) throw new ModelError("pi_cancelled", false);
        if (!(error instanceof ModelError) || !error.retryable || retry >= retries) throw error;
        await delay(base * 2 ** retry, combined);
      }
    }
  } };
  ctx.provide(MODEL_RETRY_V1, service);
} };
