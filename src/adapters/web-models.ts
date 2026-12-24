import { discovery, localListFallback } from "./models/provider-chat.ts";
import { journalEmbedding } from "./debug-journal.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EmbeddingV1 } from "../sdk/services/embedding.ts";
import { configuredModels, modelRoute, parseModelConfig } from "./model-config.ts";
import { validateUrl, defaultWebModelsConfig, validateWebModelsConfig, type WebModelsConfig, type KeyStatus, type WebModelsPublicView, type KeyPatch, type ModelTestResult } from "./models/config.ts";
import { checkConnection, type KeyVault } from "./models/connection.ts";
export * from "./models/config.ts";

function maskKey(key: string | undefined): KeyStatus {
  const trimmed = (key ?? "").trim();
  if (!trimmed) return { hasKey: false, hint: null };
  if (trimmed.length <= 8) return { hasKey: true, hint: "****" };
  return { hasKey: true, hint: `${trimmed.slice(0, 3)}…${trimmed.slice(-4)}` };
}

export function openWebModelsStore(dataDir: string) {
  const configPath = join(dataDir, "web-models.json");
  const keysPath = join(dataDir, "web-model-keys.json");

  let config: WebModelsConfig = defaultWebModelsConfig();
  if (existsSync(configPath)) {
    try {
      config = validateWebModelsConfig(JSON.parse(readFileSync(configPath, "utf8")));
    } catch {
      config = defaultWebModelsConfig();
    }
  }

  let vault: KeyVault = { llm: {}, decision: "", embedding: "" };
  if (existsSync(keysPath)) {
    try {
      const parsed = JSON.parse(readFileSync(keysPath, "utf8")) as Partial<KeyVault>;
      vault = {
        llm: parsed.llm && typeof parsed.llm === "object" ? { ...parsed.llm } : {},
        decision: typeof parsed.decision === "string" ? parsed.decision : "",
        embedding: typeof parsed.embedding === "string" ? parsed.embedding : "",
      };
    } catch {
      vault = { llm: {}, decision: "", embedding: "" };
    }
  }

  function persist() {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(configPath, JSON.stringify(config, null, 2), "utf8");
    writeFileSync(keysPath, JSON.stringify(vault, null, 2), "utf8");
  }

  function publicView(): WebModelsPublicView {
    const llmKeys: Record<string, KeyStatus> = {};
    for (const pid of Object.keys(config.llm.providers)) {
      llmKeys[pid] = maskKey(vault.llm[pid]);
    }
    return {
      config: structuredClone(config),
      keys: {
        llm: llmKeys,
        decision: maskKey(vault.decision),
        embedding: maskKey(vault.embedding),
      },
    };
  }

  function save(nextConfig: unknown, keyPatch?: KeyPatch): WebModelsPublicView {
    const validated = validateWebModelsConfig(nextConfig);
    // Never reuse a stored credential after moving a provider to another endpoint.
    for (const [id, key] of Object.entries(vault.llm)) {
      const next = validated.llm.providers[id];
      if (key && next && config.llm.providers[id]?.baseUrl !== next.baseUrl && keyPatch?.llm?.[id] !== null && !keyPatch?.llm?.[id]?.trim())
        throw Error("供应商地址已改变，请重新填写或清除该供应商密钥");
    }
    if (vault.embedding && config.embedding.baseUrl !== validated.embedding.baseUrl && keyPatch?.embedding !== null && !keyPatch?.embedding?.trim())
      throw Error("Embedding 地址已改变，请重新填写或清除密钥");
    config = validated;
    if (keyPatch) {
      if (keyPatch.llm) {
        for (const [pid, val] of Object.entries(keyPatch.llm)) {
          if (val === null) delete vault.llm[pid];
          else if (typeof val === "string" && val.trim()) vault.llm[pid] = val.trim();
        }
      }
      if (keyPatch.decision === null) vault.decision = "";
      else if (typeof keyPatch.decision === "string" && keyPatch.decision.trim()) vault.decision = keyPatch.decision.trim();
      if (keyPatch.embedding === null) vault.embedding = "";
      else if (typeof keyPatch.embedding === "string" && keyPatch.embedding.trim()) vault.embedding = keyPatch.embedding.trim();
    }
    for (const pid of Object.keys(vault.llm)) {
      if (!Object.hasOwn(config.llm.providers,pid)) delete vault.llm[pid];
    }
    persist();
    return publicView();
  }

  function savePreset(id: unknown, model: unknown): WebModelsPublicView {
    if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id) || Object.hasOwn(Object.prototype,id))
      throw Error("invalid_preset_id");
    const next = structuredClone(config);
    next.llm.models[id] = model as WebModelsConfig["llm"]["models"][string];
    const validated = validateWebModelsConfig(next);
    // Only the selected model may change. Never persist other drafts or rewrite the key vault.
    next.llm.models[id] = validated.llm.models[id];
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(configPath, JSON.stringify(next, null, 2), "utf8");
    config = next;
    return publicView();
  }

  async function listModels(body: Record<string,unknown>, transport: typeof fetch = fetch) {
    const embedding = body.kind === "embedding";
    if ((!embedding && body.kind !== "llm") || typeof body.baseUrl !== "string") throw Error("invalid_provider");
    const base = validateUrl(body.baseUrl, true);
    const id = typeof body.provider === "string" ? body.provider : "";
    const saved = embedding ? config.embedding : Object.hasOwn(config.llm.providers,id) ? config.llm.providers[id] : undefined;
    const draftKey = typeof body.key === "string" ? body.key.trim() : "";
    const previous = embedding ? vault.embedding : Object.hasOwn(vault.llm,id) ? vault.llm[id] : "";
    if (!draftKey && previous && saved?.baseUrl.replace(/\/+$/, "") !== base) throw Error("provider_changed");
    const key = draftKey || previous;
    if (!key && !["localhost","127.0.0.1","[::1]"].includes(new URL(base).hostname)) throw Error("key_required");
    const {url,headers}=discovery(base,key,embedding);
    const init: RequestInit = {method:"GET", redirect:"error", signal:AbortSignal.timeout(12000), headers};
    let response = await transport(url, init);
    const fallback = response.status === 404 && localListFallback(base);
    if (fallback) response = await transport(fallback, init);
    if (!response.ok) throw Error("provider_" + response.status);
    const payload = await response.json() as {data?:unknown[]; models?:unknown[]};
    const rows=Array.isArray(payload)?payload:payload?.data??payload?.models;
    if (!Array.isArray(rows)) throw Error("invalid_response");
    const ids = new Set<string>();
    for (const row of rows) {
      const item=row as {id?:unknown;name?:unknown}|null;
      const id = typeof row==="string"?row:item?.id??item?.name;
      if (typeof id === "string" && id.trim() && id.length <= 256 && (!key || !id.includes(key))) ids.add(id.trim());
    }
    return [...ids].sort();
  }

  async function testConnection(
    req: { kind: "llm" | "decision" | "embedding"; preset?: string },
    transport: typeof fetch = fetch,
  ): Promise<ModelTestResult> {
    return checkConnection(config, vault, req, transport);
  }

  function createEmbeddingService(transport: typeof fetch = fetch): EmbeddingV1 | null {
    const emb = config.embedding;
    if (!emb.enabled || !emb.baseUrl || !emb.model) return null;
    const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(emb.baseUrl);
    const apiKey = vault.embedding;
    if (!apiKey && !isLoopback) return null;
    let host = "custom";
    try { host = new URL(emb.baseUrl).host || "custom"; } catch { return null; }
    const url = `${emb.baseUrl.replace(/\/+$/, "")}/embeddings`;
    const dims = emb.dimensions;
    const space = Object.freeze({
      provider: host,
      model: emb.model,
      revision: emb.requestDimensions ? `mrl-${dims}` : "default",
      dimensions: dims,
    });
    return {
      space,
      async embed(texts, signal) {
        if (!texts.length) return [];
        const deadline = AbortSignal.timeout(Math.max(1000, emb.timeoutMs));
        const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
        const started = performance.now();
        const res = await transport(url, {
          method: "POST",
          redirect: "error",
          headers,
          body: JSON.stringify({
            model: emb.model,
            input: texts,
            encoding_format: "float",
            ...(emb.requestDimensions ? { dimensions: dims } : {}),
          }),
          signal: combined,
        });
        if (!res.ok) throw new Error(`embedding_http_${res.status}`);
        const payload = (await res.json()) as { data?: { index?: number; embedding?: number[] }[] };
        const rows = payload.data;
        if (!Array.isArray(rows) || rows.length !== texts.length) {
          throw new Error("embedding_response_invalid");
        }
        const ordered: number[][] = new Array(texts.length);
        for (let i = 0; i < rows.length; i++) {
          const item = rows[i];
          const idx = typeof item?.index === "number" ? item.index : i;
          if (!Array.isArray(item?.embedding) || item.embedding.length !== dims) {
            throw new Error(`embedding_dimension_mismatch_${item?.embedding?.length ?? 0}_vs_${dims}`);
          }
          ordered[idx] = item.embedding;
        }
        const tokens = (payload as {usage?:{total_tokens?:number}}).usage?.total_tokens;
        journalEmbedding(emb.model, performance.now()-started, texts.length, Number.isSafeInteger(tokens) ? tokens : undefined);
        return ordered;
      },
    };
  }

  function createModelAccessFromConfig(transport: typeof fetch = fetch): {
    access: ReturnType<typeof configuredModels> | null;
    protocol: "hybrid" | "json";
    meta: { provider: string; model: string; preset: string } | null;
    warning?: string;
  } {
    if (config.activeMode !== "model") {
      return { access: null, protocol: config.llm.protocol, meta: null };
    }
    const modelIds = Object.keys(config.llm.models);
    if (!modelIds.length) {
      return { access: null, protocol: config.llm.protocol, meta: null, warning: "尚未配置 LLM 模型预设" };
    }
    try {
      const parsedCfg = parseModelConfig({
        providers: config.llm.providers,
        models: config.llm.models,
        ...(config.llm.defaultModel ? { defaultModel: config.llm.defaultModel } : {}),
        ...(Object.keys(config.llm.tasks).length ? { tasks: config.llm.tasks } : {}),
        ...(Object.keys(config.llm.limits).length ? { limits: config.llm.limits } : {}),
      });
      const route = modelRoute(parsedCfg, "character");
      const access = configuredModels(
        parsedCfg,
        (providerId, baseUrl) => {
          const savedKey = (vault.llm[providerId] ?? "").trim();
          if (savedKey) return savedKey;
          const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(baseUrl);
          if (isLoopback) return "local-loopback";
          throw Error(`missing_api_key_${providerId}`);
        },
        () => true,
        transport,
      );
      return {
        access,
        protocol: config.llm.protocol,
        meta: {
          provider: route.model.provider,
          model: route.model.model,
          preset: route.preset,
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "model_config_invalid";
      return {
        access: null,
        protocol: config.llm.protocol,
        meta: null,
        warning: msg.startsWith("missing_api_key_")
          ? `供应商「${msg.slice("missing_api_key_".length)}」尚未填写 API Key，暂回退至离线模式`
          : `真实模型装配失败（${msg}），暂回退至离线模式`,
      };
    }
  }

  return {
    redact(text: string) {
      for (const key of [...Object.values(vault.llm), vault.decision, vault.embedding]) {
        if (key) text = text.replaceAll(key, "[隐藏]");
      }
      return text;
    },
    decisionSettings:()=>({config:{...config.decision},apiKey:vault.decision?.trim()??""}),
    getConfig: () => structuredClone(config),
    publicView,
    save,
    testConnection,
    listModels,
    savePreset,
    createEmbeddingService,
    createModelAccessFromConfig,
  };
}
