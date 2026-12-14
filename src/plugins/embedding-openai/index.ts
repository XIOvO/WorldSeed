import type { WorldProfile } from "../../sdk/index.ts";
import { EMBEDDING_V1, type EmbeddingSpace, type EmbeddingV1 } from "../../sdk/services/embedding.ts";
import { classifyModelError, ModelError } from "../../sdk/services/model-error.ts";

export interface EmbeddingBinding extends EmbeddingSpace {
  /** Trusted API root including version, e.g. https://api.example.com/v1 */
  baseUrl: string;
  apiKey: string;
  /** Only send dimensions to models that support shortening. Always check the actual width. */
  requestDimensions?: boolean;
  timeoutMs?: number;
}

const invalid = () => new ModelError("embedding_response_invalid", false);
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function endpoint(base: string): string {
  if (typeof base !== "string" || !/^https:\/\/[^/]/i.test(base) || /[\s\\?#@]/.test(base)) {
    throw Error("embedding_endpoint_invalid");
  }
  let url: URL;
  try { url = new URL(base); } catch { throw Error("embedding_endpoint_invalid"); }
  url.pathname = url.pathname.replace(/\/+$/, "") + "/embeddings";
  return url.href;
}

function requestTexts(texts: readonly string[]): string[] {
  if (!Array.isArray(texts) || !texts.length || texts.length > 64) throw new ModelError("embedding_input_invalid", false);
  let total = 0;
  const batch: string[] = [];
  for (const text of texts) {
    if (typeof text !== "string" || text.length > 32_768 || !text.trim() || (total += text.length) > 131_072) {
      throw new ModelError("embedding_input_invalid", false);
    }
    batch.push(text);
  }
  return batch;
}

// Bound decoded bytes even for streamed or compressed bodies without a reliable Content-Length.
async function readJson(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      limit -= value.byteLength;
      if (limit < 0) throw invalid();
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    await reader.cancel().catch(() => {});
    throw invalid();
  } finally { reader.releaseLock(); }
}

function vectors(body: unknown, count: number, space: EmbeddingSpace): number[][] {
  if (!record(body) || body.model !== space.model || !Array.isArray(body.data) || body.data.length !== count) throw invalid();
  const ordered: number[][] = [];
  for (const row of body.data) {
    if (!record(row)) throw invalid();
    const { index, embedding } = row;
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= count || ordered[index]) throw invalid();
    if (!Array.isArray(embedding) || embedding.length !== space.dimensions ||
        !embedding.every(x => Number.isFinite(x) && Number.isFinite(Math.fround(x))) ||
        !embedding.some(x => Math.fround(x) !== 0)) throw invalid();
    ordered[index] = embedding;
  }
  return ordered;
}

/** Only trusted composition binds credentials and destination. No profile can redirect this key. */
export function openAIEmbeddings(binding: EmbeddingBinding): WorldProfile["plugins"][number] {
  const { provider, model, revision, dimensions, apiKey, timeoutMs = 15_000, requestDimensions = false } = binding;
  const url = endpoint(binding.baseUrl);
  if (![provider, model, revision].every(s => typeof s === "string" && /^[a-zA-Z0-9._:/-]{1,160}$/.test(s)) ||
      !Number.isInteger(dimensions) || dimensions < 1 || dimensions > 8192 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000 || typeof requestDimensions !== "boolean") {
    throw Error("embedding_config_invalid");
  }
  if (typeof apiKey !== "string" || !/^[!-~]{1,4096}$/.test(apiKey)) throw Error("embedding_key_required");
  const space = Object.freeze({ provider, model, revision, dimensions });
  const config = Object.freeze({ ...space, requestDimensions, timeoutMs });
  return { config, module: {
    id: "embedding-openai", version: "1.0.0", inject: [], provides: [EMBEDDING_V1],
    apply(ctx, supplied) {
      if (!record(supplied) || Object.keys(supplied).length !== Object.keys(config).length ||
          Object.entries(config).some(([k, v]) => supplied[k] !== v)) throw Error("embedding_config_mismatch");
      const shutdown = new AbortController();
      ctx.effect(() => () => shutdown.abort());
      const service: EmbeddingV1 = { space, async embed(texts, signal) {
        const input = requestTexts(texts);
        const deadline = AbortSignal.timeout(timeoutMs);
        const combined = AbortSignal.any(signal ? [shutdown.signal, signal, deadline] : [shutdown.signal, deadline]);
        try {
          combined.throwIfAborted();
          const response = await fetch(url, {
            method: "POST", signal: combined, redirect: "error", credentials: "omit",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
            body: JSON.stringify({ model, input, encoding_format: "float", ...(requestDimensions ? { dimensions } : {}) }),
          });
          if (!response.ok) {
            const error = await readJson(response, 16_384).catch(() => null);
            throw classifyModelError({ status: response.status, error: record(error) ? error.error : undefined });
          }
          const data = await readJson(response, 16_384 + input.length * (256 + dimensions * 32));
          const result = vectors(data, input.length, space);
          combined.throwIfAborted();
          return result;
        } catch (error) {
          if (shutdown.signal.aborted || signal?.aborted) throw new ModelError("embedding_cancelled", false);
          if (deadline.aborted) throw new ModelError("model_timeout", true);
          if (error instanceof ModelError) throw error;
          throw new ModelError("embedding_transport_failed", false);
        }
      } };
      ctx.provide(EMBEDDING_V1, Object.freeze(service));
    },
  } };
}
