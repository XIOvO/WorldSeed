import { sendChat } from "./models/provider-chat.ts";
import { createProvider, envApiKeyAuth, type Model, type ProviderStreams } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import {wireContext} from "./prompt-layout.ts";
import { createModelAccess, samplingContext, tasks, type ModelAccessOptions, type ModelPreset, type ModelTask } from "./model-access.ts";

interface Endpoint {
  baseUrl: string;
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  streamUsage?: boolean;
}
export interface ModelConfig {
  providers: Record<string, Endpoint>;
  models: Record<string, ModelPreset & { contextWindow: number }>;
  defaultModel?: string;
  tasks?: ModelAccessOptions["tasks"];
  limits?: ModelAccessOptions["limits"];
}

function invalid(): never { throw Error("model_file_invalid"); }
function fields(value: unknown, keys?: string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    (keys && Object.keys(value).some(k => !keys.includes(k)))) invalid();
}
function name(s: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(s) || Object.hasOwn(Object.prototype, s)) invalid();
}
function endpoint(raw: string) {
  if (typeof raw !== "string" || !/^https?:\/\//.test(raw) || /[?#@\\\s]/.test(raw)) invalid();
  const url = URL.parse(raw);
  if (!url || url.username || url.password || url.search || url.hash ||
    (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) invalid();
  const base = url.href.replace(/\/+$/, "");
  if (base.endsWith("/chat/completions")) invalid();
  return base;
}

/** Static configuration only. Credentials and policy come from the trusted application. */
export function parseModelConfig(input: unknown): ModelConfig {
  fields(input, ["providers", "models", "defaultModel", "tasks", "limits"]);
  const config = structuredClone(input) as ModelConfig;
  fields(config.providers);
  fields(config.models);
  if (config.limits !== undefined) fields(config.limits, ["concurrency", "maxQueued", "maxCalls", "budgetUsd", "budgetCny"]);
  if (config.tasks !== undefined) fields(config.tasks, [...tasks]);
  for (const [id, p] of Object.entries(config.providers)) {
    name(id);
    fields(p, ["baseUrl", "maxTokensField", "streamUsage"]);
    p.baseUrl = endpoint(p.baseUrl);
    if (p.maxTokensField !== undefined && !["max_tokens", "max_completion_tokens"].includes(p.maxTokensField)) invalid();
    if (p.streamUsage !== undefined && typeof p.streamUsage !== "boolean") invalid();
  }
  const windows = new Map<string, number>();
  for (const [id, m] of Object.entries(config.models)) {
    name(id);
    fields(m, ["provider", "model", "contextWindow", "maxTokens", "timeoutMs", "temperature", "topP", "frequencyPenalty", "presencePenalty", "seed", "pricing", "usdPerMillion"]);
    if (typeof m.provider !== "string" || !Object.hasOwn(config.providers, m.provider) ||
        typeof m.model !== "string" || !m.model || m.model.length > 240 || /[\s\x00-\x1f\x7f]/.test(m.model) ||
        !Number.isSafeInteger(m.contextWindow)) invalid();
    // Pi 0.84.1 simple requests reserve 4096 tokens before counting the prompt.
    if (m.contextWindow <= 4096) throw Error("model_context_too_small");
    const key = JSON.stringify([m.provider, m.model]);
    if (windows.has(key) && windows.get(key) !== m.contextWindow) invalid();
    windows.set(key, m.contextWindow);
  }
  if (!config.defaultModel && !Object.keys(config.tasks ?? {}).length) invalid();
  for (const ref of Object.values(config.tasks ?? {})) if (typeof ref !== "string") invalid();
  if (config.defaultModel !== undefined && typeof config.defaultModel !== "string") invalid();
  // Exercise the same price and routing validators as the game, without resolving credentials.
  assemble(config, () => "offline-validation", () => false, async () => invalid());
  return config;
}

function compatible(id: string, endpoint: Endpoint, specs: ModelPresetWithWindow[], transport: typeof fetch) {
  const { baseUrl } = endpoint;
  const models = new Map<string, Model<"openai-completions">>();
  for (const m of specs) {
    const prev = models.get(m.model);
    const cap = Math.max(prev?.maxTokens ?? 4096, m.maxTokens ?? 4096);
    models.set(m.model, {
      id: m.model, name: m.model, api: "openai-completions", provider: id, baseUrl,
      reasoning: false, input: ["text"], contextWindow: m.contextWindow, maxTokens: Math.min(cap, Math.max(4096, m.contextWindow - 1)),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false,
        supportsUsageInStreaming: endpoint.streamUsage ?? true, maxTokensField: endpoint.maxTokensField ?? "max_tokens" },
    });
  }
  const send: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== baseUrl + "/chat/completions") throw Error("model_endpoint_mismatch");
    const sampling = samplingContext.getStore();
    let nextInit: RequestInit = { ...init, redirect: "error" };
    if (sampling && typeof nextInit.body === "string") {
      try {
        const parsed = JSON.parse(nextInit.body) as Record<string, unknown>;
        if (sampling.topP !== undefined) parsed.top_p = sampling.topP;
        if (sampling.frequencyPenalty !== undefined) parsed.frequency_penalty = sampling.frequencyPenalty;
        if (sampling.presencePenalty !== undefined) parsed.presence_penalty = sampling.presencePenalty;
        if (sampling.seed !== undefined) parsed.seed = sampling.seed;
        nextInit = { ...nextInit, body: JSON.stringify(parsed) };
      } catch {
        // Leave body untouched if non-JSON.
      }
    }
    const wire=wireContext.getStore();
    if(wire){
      if(typeof nextInit.body!=="string") throw Error("model_body_invalid");
      const body=JSON.parse(nextInit.body);
      if(wire.messages){
        body.messages=wire.messages;
        nextInit={...nextInit,body:JSON.stringify(body)};
      }
      wire.sent=body.messages;
    }
    return sendChat(transport, input, nextInit);
  };
  const api = openAICompletionsApi();
  const streams: ProviderStreams = {
    stream: (m, c, o) => api.stream(m, c, { ...o, fetch: send }),
    streamSimple: (m, c, o) => api.streamSimple(m, c, { ...o, fetch: send }),
  };
  return createProvider({ id, baseUrl, auth: { apiKey: envApiKeyAuth("Model API key", []) },
    models: [...models.values()], api: streams });
}
type ModelPresetWithWindow = ModelConfig["models"][string];
type Grant = NonNullable<ModelAccessOptions["allow"]>;
type ResolveKey = (provider: string, baseUrl: string) => string;
function assemble(config: ModelConfig, key: ResolveKey, allow: Grant, transport: typeof fetch, hooks?:Pick<ModelAccessOptions,"layout"|"observe">) {
  const providers: ModelAccessOptions["providers"] = {};
  for (const [id, p] of Object.entries(config.providers)) {
    const specs = Object.values(config.models).filter(m => m.provider === id);
    if (specs.length) providers[id] = {
      provider: compatible(id, p, specs, transport), mode: "remote", apiKey: key(id, p.baseUrl),
    };
  }
  return createModelAccess({ ...config, providers, allow,chatCompletions:true,layout:hooks?.layout,observe:hooks?.observe });
}

export function configuredModels(input: unknown, key: ResolveKey, allow: Grant, transport: typeof fetch = fetch,hooks?:Pick<ModelAccessOptions,"layout"|"observe">) {
  return assemble(parseModelConfig(input), key, allow, transport,hooks);
}

export function modelRoute(config: ModelConfig, task: ModelTask) {
  const preset = config.tasks?.[task] ?? (task==="gm" || task==="routing" || task==="initialization" && !config.defaultModel?config.tasks?.opening:undefined) ?? config.defaultModel;
  if (!tasks.includes(task) || !preset || !Object.hasOwn(config.models, preset)) throw Error("model_route_missing");
  const model = config.models[preset];
  const provider = config.providers[model.provider];
  return { preset, model, provider };
}
