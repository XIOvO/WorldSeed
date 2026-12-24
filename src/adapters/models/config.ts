import { tasks, type ModelTask } from "../model-access.ts";
import { parseModelConfig } from "../model-config.ts";
import type {
  KeyPatch,
  KeyStatus,
  LlmModelConfig,
  LlmProviderConfig,
  WebModelsConfig,
  WebModelsPublicView,
} from "../web-contracts.ts";

export type {
  KeyPatch,
  KeyStatus,
  LlmModelConfig,
  LlmProviderConfig,
  WebModelsConfig,
  WebModelsPublicView,
};

export interface ModelTestResult {
  ok: boolean;
  kind: "llm" | "decision" | "embedding";
  latencyMs: number;
  detail: string;
  actualDimensions?: number;
  error?: string;
}

export function defaultWebModelsConfig(): WebModelsConfig {
  return {
    activeMode: "offline-hybrid",
    llm: {
      protocol: "hybrid",
      providers: {
        main: {
          baseUrl: "https://api.openai.com/v1",
          maxTokensField: "max_tokens",
          streamUsage: true,
        },
      },
      models: {
        quality: {
          provider: "main",
          model: "gpt-4o-mini",
          contextWindow: 32768,
          maxTokens: 2048,
          timeoutMs: 45000,
          temperature: 0.78,
          topP: 0.92,
          frequencyPenalty: 0.15,
          presencePenalty: 0.1,
        },
        compact: {
          provider: "main",
          model: "gpt-4o-mini",
          contextWindow: 32768,
          maxTokens: 2048,
          timeoutMs: 45000,
          temperature: 0.25,
          topP: 0.85,
        },
      },
      defaultModel: "quality",
      tasks: {
        character: "quality",
        summary: "compact",
        cognition: "quality",
        identity: "quality",
        initialization: "quality",
        opening: "quality",
        passage: "compact",
        routing: "compact",
      },
      limits: {
        concurrency: 2,
        maxQueued: 8,
        maxCalls: 100,
      },
    },
    decision: {
      enabled: false,
      supplier: "typesafe",
      model: "jev-1.16.0",
      timeoutMs: 10000,
      useForIntent: false,
      useForPlot: true,
      useForRerank: true,
      maxCalls: 64,
      budgetUsd: 0.2,
    },
    embedding: {
      enabled: false,
      baseUrl: "https://api.openai.com/v1",
      model: "text-embedding-3-small",
      dimensions: 1536,
      requestDimensions: false,
      timeoutMs: 15000,
      vectorBackend: "auto",
      graphRecall: false,
    },
  };
}

export function validateUrl(raw: string, allowLocalHttp: boolean): string {
  const s = raw.trim();
  if (!/^https?:\/\//.test(s) || /[?#@\\\s]/.test(s)) throw Error("model_url_invalid");
  const u = new URL(s);
  if (u.username || u.password || u.search || u.hash) throw Error("model_url_invalid");
  if (u.protocol !== "https:" && !(allowLocalHttp && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))) {
    throw Error("model_url_https_required");
  }
  return u.href.replace(/\/+$/, "");
}

export function validateWebModelsConfig(input: unknown): WebModelsConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("web_models_config_invalid");
  const raw = input as Partial<WebModelsConfig>;
  const base = defaultWebModelsConfig();

  const activeMode = raw.activeMode ?? base.activeMode;
  if (!["offline-rule", "offline-hybrid", "model"].includes(activeMode)) throw Error("invalid_active_mode");

  // 1. Validate LLM section via existing parseModelConfig
  const rawLlm = raw.llm ?? base.llm;
  const protocol = rawLlm.protocol ?? "hybrid";
  if (protocol !== "hybrid" && protocol !== "json") throw Error("invalid_llm_protocol");

  const providersObj = rawLlm.providers ?? {};
  const modelsObj = rawLlm.models ?? {};
  const hasModels = Object.keys(modelsObj).length > 0;
  let validatedLlm = {
    protocol: protocol as "hybrid" | "json",
    providers: {} as Record<string, LlmProviderConfig>,
    models: {} as Record<string, LlmModelConfig>,
    defaultModel: typeof rawLlm.defaultModel === "string" ? rawLlm.defaultModel : "",
    tasks: {} as Partial<Record<ModelTask, string>>,
    limits: { ...(rawLlm.limits ?? {}) },
  };

  if (hasModels) {
    const parsed = parseModelConfig({
      providers: providersObj,
      models: modelsObj,
      ...(validatedLlm.defaultModel ? { defaultModel: validatedLlm.defaultModel } : {}),
      ...(rawLlm.tasks && Object.keys(rawLlm.tasks).length > 0 ? { tasks: rawLlm.tasks } : {}),
      ...(rawLlm.limits && Object.keys(rawLlm.limits).length > 0 ? { limits: rawLlm.limits } : {}),
    });
    validatedLlm = {
      protocol,
      providers: parsed.providers,
      models: parsed.models,
      defaultModel: parsed.defaultModel ?? Object.keys(parsed.models)[0] ?? "",
      tasks: parsed.tasks ?? {},
      limits: parsed.limits ?? {},
    };
  } else {
    for (const [id, p] of Object.entries(providersObj)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id)) throw Error("invalid_provider_id");
      validatedLlm.providers[id] = {
        baseUrl: validateUrl(p.baseUrl, true),
        ...(p.maxTokensField ? { maxTokensField: p.maxTokensField } : {}),
        ...(typeof p.streamUsage === "boolean" ? { streamUsage: p.streamUsage } : {}),
      };
    }
  }

  // 2. Validate Decision (Jev) section
  const rawDec = { ...base.decision, ...(raw.decision ?? {}) };
  if (rawDec.supplier !== "typesafe" && rawDec.supplier !== "jevmodel") throw Error("invalid_decision_supplier");
  if (!/^jev-(?:latest|preview|\d+\.\d+\.\d+)$/.test(rawDec.model)) throw Error("invalid_decision_model");
  if (!Number.isInteger(rawDec.timeoutMs) || rawDec.timeoutMs < 500 || rawDec.timeoutMs > 50_000) {
    throw Error("invalid_decision_timeout");
  }
  if (!Number.isInteger(rawDec.maxCalls) || rawDec.maxCalls < 1 || rawDec.maxCalls > 10_000) {
    throw Error("invalid_decision_max_calls");
  }
  if (typeof rawDec.budgetUsd !== "number" || !Number.isFinite(rawDec.budgetUsd) || rawDec.budgetUsd < 0) {
    throw Error("invalid_decision_budget");
  }

  // 3. Validate Embedding section
  const rawEmb = { ...base.embedding, ...(raw.embedding ?? {}) };
  const embUrl = rawEmb.baseUrl.trim() ? validateUrl(rawEmb.baseUrl, true) : "";
  if (rawEmb.enabled && (!embUrl || !rawEmb.model.trim())) throw Error("invalid_embedding_config");
  if (!Number.isInteger(rawEmb.dimensions) || rawEmb.dimensions < 16 || rawEmb.dimensions > 16384) {
    throw Error("invalid_embedding_dimensions");
  }
  if (!Number.isInteger(rawEmb.timeoutMs) || rawEmb.timeoutMs < 500 || rawEmb.timeoutMs > 60_000) {
    throw Error("invalid_embedding_timeout");
  }
  if (!["exact", "auto", "usearch"].includes(rawEmb.vectorBackend)) {
    throw Error("invalid_vector_backend");
  }

  // Ensure tasks only contain known ModelTask keys
  const cleanTasks: Partial<Record<ModelTask, string>> = {};
  for (const t of tasks) {
    const ref = validatedLlm.tasks[t];
    if (typeof ref === "string" && ref) cleanTasks[t] = ref;
  }
  validatedLlm.tasks = cleanTasks;

  return {
    activeMode: activeMode as WebModelsConfig["activeMode"],
    llm: validatedLlm,
    decision: {
      enabled: Boolean(rawDec.enabled),
      supplier: rawDec.supplier,
      model: rawDec.model,
      timeoutMs: rawDec.timeoutMs,
      useForIntent: Boolean(rawDec.useForIntent),
      useForPlot:rawDec.useForPlot===true,
      useForRerank: Boolean(rawDec.useForRerank),
      maxCalls: rawDec.maxCalls,
      budgetUsd: rawDec.budgetUsd,
    },
    embedding: {
      enabled: Boolean(rawEmb.enabled),
      baseUrl: embUrl,
      model: rawEmb.model.trim(),
      dimensions: rawEmb.dimensions,
      requestDimensions: Boolean(rawEmb.requestDimensions),
      timeoutMs: rawEmb.timeoutMs,
      vectorBackend: rawEmb.vectorBackend,
      graphRecall: Boolean(rawEmb.graphRecall),
    },
  };
}

