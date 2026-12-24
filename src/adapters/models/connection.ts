import { sendChat } from "./provider-chat.ts";
import type { WebModelsConfig, ModelTestResult } from "./config.ts";
export interface KeyVault {
  llm: Record<string, string>;
  decision: string;
  embedding: string;
}

const JEV_ENDPOINTS = {
  typesafe: "https://api.typesafe.ai/v1/systemone",
  jevmodel: "https://jevmodel.org/v1/systemone",
} as const;

export async function checkConnection(
  config: WebModelsConfig, vault: KeyVault,
  req: { kind: "llm" | "decision" | "embedding"; preset?: string },
  transport: typeof fetch = fetch,
): Promise<ModelTestResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);

  if (req.kind === "llm") {
    const presetId = req.preset && config.llm.models[req.preset] ? req.preset : config.llm.defaultModel;
    const modelSpec = config.llm.models[presetId];
    if (!modelSpec) return { ok: false, kind: "llm", latencyMs: elapsed(), detail: "", error: "未找到指定的 LLM 模型预设" };
    const providerSpec = config.llm.providers[modelSpec.provider];
    if (!providerSpec) return { ok: false, kind: "llm", latencyMs: elapsed(), detail: "", error: "未找到对应的供应商配置" };
    const apiKey = vault.llm[modelSpec.provider];
    if (!apiKey && !["localhost","127.0.0.1","[::1]"].includes(new URL(providerSpec.baseUrl).hostname)) return { ok: false, kind: "llm", latencyMs: elapsed(), detail: "", error: `供应商「${modelSpec.provider}」尚未填写 API Key` };

    const url = `${providerSpec.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const maxField = providerSpec.maxTokensField ?? "max_tokens";
    try {
      const res = await sendChat(transport, url, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? {Authorization: `Bearer ${apiKey}`} : {}),
        },
        body: JSON.stringify({
          model: modelSpec.model,
          messages: [{ role: "user", content: "Reply OK" }],
          [maxField]: 8,
          stream: false,
        }),
        signal: AbortSignal.timeout(Math.min(modelSpec.timeoutMs ?? 15000, 20000)),
      });
      if (!res.ok) {
        return { ok: false, kind: "llm", latencyMs: elapsed(), detail: "", error: `HTTP ${res.status}` };
      }
      const data = (await res.json()) as { choices?: { message?: { content?: string } }[]; model?: string };
      const reply = data.choices?.[0]?.message?.content?.trim() ?? "";
      return {
        ok: true,
        kind: "llm",
        latencyMs: elapsed(),
        detail: `连通成功（${data.model ?? modelSpec.model}）${reply ? ` · 返回「${reply.slice(0, 24)}」` : ""}`,
      };
    } catch (err) {
      return {
        ok: false,
        kind: "llm",
        latencyMs: elapsed(),
        detail: "",
        error: err instanceof Error ? err.message : "连接失败",
      };
    }
  }

  if (req.kind === "decision") {
    const apiKey = vault.decision;
    if (!apiKey) return { ok: false, kind: "decision", latencyMs: elapsed(), detail: "", error: "决策模型尚未填写 API Key" };
    const url = JEV_ENDPOINTS[config.decision.supplier];
    try {
      const res = await transport(url, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: config.decision.model,
          state: { ping: "ok" },
          questions: {
            ready: { type: "noul", instructions: "Is the service reachable? Answer true." },
          },
        }),
        signal: AbortSignal.timeout(Math.min(config.decision.timeoutMs, 15000)),
      });
      if (!res.ok) {
        return { ok: false, kind: "decision", latencyMs: elapsed(), detail: "", error: `HTTP ${res.status}` };
      }
      return {
        ok: true,
        kind: "decision",
        latencyMs: elapsed(),
        detail: `连通成功（${config.decision.supplier} · ${config.decision.model}）`,
      };
    } catch (err) {
      return {
        ok: false,
        kind: "decision",
        latencyMs: elapsed(),
        detail: "",
        error: err instanceof Error ? err.message : "连接失败",
      };
    }
  }

  // embedding
  const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(config.embedding.baseUrl);
  const apiKey = vault.embedding;
  if (!apiKey && !isLoopback) return { ok: false, kind: "embedding", latencyMs: elapsed(), detail: "", error: "Embedding 模型尚未填写 API Key" };
  if (!config.embedding.baseUrl || !config.embedding.model) {
    return { ok: false, kind: "embedding", latencyMs: elapsed(), detail: "", error: "请先填写 Embedding Base URL 与模型名称" };
  }
  const url = `${config.embedding.baseUrl.replace(/\/+$/, "")}/embeddings`;
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await transport(url, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({
        model: config.embedding.model,
        input: ["WorldSeed embedding connectivity check"],
        ...(config.embedding.requestDimensions ? { dimensions: config.embedding.dimensions } : {}),
      }),
      signal: AbortSignal.timeout(Math.min(config.embedding.timeoutMs, 20000)),
    });
    if (!res.ok) {
      return { ok: false, kind: "embedding", latencyMs: elapsed(), detail: "", error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { data?: { embedding?: number[] }[] };
    const vec = data.data?.[0]?.embedding;
    if (!Array.isArray(vec) || vec.length === 0) {
      return { ok: false, kind: "embedding", latencyMs: elapsed(), detail: "", error: "未返回有效向量数组" };
    }
    const match = vec.length === config.embedding.dimensions;
    return {
      ok: match,
      kind: "embedding",
      latencyMs: elapsed(),
      actualDimensions: vec.length,
      detail: match
        ? `连通成功 · 实际维度 ${vec.length} 与配置一致`
        : `连通成功但维度不匹配：实际 ${vec.length}，配置为 ${config.embedding.dimensions}`,
      ...(match ? {} : { error: `维度不匹配（实际 ${vec.length} ≠ 配置 ${config.embedding.dimensions}）` }),
    };
  } catch (err) {
    return {
      ok: false,
      kind: "embedding",
      latencyMs: elapsed(),
      detail: "",
      error: err instanceof Error ? err.message : "连接失败",
    };
  }
}

