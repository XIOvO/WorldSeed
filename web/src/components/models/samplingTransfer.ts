import type { SamplingPreset } from "../../models/sampling.ts";
import type { WebModelsConfig } from "../../types.ts";

type LlmModelConfig = WebModelsConfig["llm"]["models"][string];

export function buildSamplingPatch(m: LlmModelConfig): SamplingPreset["patch"] {
  return {
    temperature: m.temperature ?? 0.7,
    topP: m.topP ?? 0.95,
    frequencyPenalty: m.frequencyPenalty ?? 0,
    presencePenalty: m.presencePenalty ?? 0,
    maxTokens: m.maxTokens ?? 2048,
    timeoutMs: m.timeoutMs ?? 45000,
    ...(m.seed !== undefined ? { seed: m.seed } : {}),
  };
}

export function parseImportedSamplingPreset(
  rawText: string,
  fileName: string,
): { label: string; patch: SamplingPreset["patch"] } | { error: string } {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return { error: "JSON 文件格式无效，无法解析。" };
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const temperature = num(parsed.temperature ?? parsed.temp);
  const topP = num(parsed.topP ?? parsed.top_p);
  const frequencyPenalty = num(parsed.frequencyPenalty ?? parsed.frequency_penalty ?? parsed.freq_pen);
  const presencePenalty = num(parsed.presencePenalty ?? parsed.presence_penalty ?? parsed.pres_pen);
  const maxTokens = num(parsed.maxTokens ?? parsed.max_tokens ?? parsed.openai_max_tokens);
  const timeoutMs = num(parsed.timeoutMs);
  const seed = num(parsed.seed);
  const label =
    (typeof parsed.name === "string" && parsed.name.trim()) ||
    (typeof parsed.label === "string" && parsed.label.trim()) ||
    fileName.replace(/\.json$/i, "");

  const patch: SamplingPreset["patch"] = {
    ...(temperature !== undefined ? { temperature: Math.min(2, Math.max(0, temperature)) } : {}),
    ...(topP !== undefined ? { topP: Math.min(1, Math.max(0.05, topP)) } : {}),
    ...(frequencyPenalty !== undefined ? { frequencyPenalty: Math.min(2, Math.max(-2, frequencyPenalty)) } : {}),
    ...(presencePenalty !== undefined ? { presencePenalty: Math.min(2, Math.max(-2, presencePenalty)) } : {}),
    ...(maxTokens !== undefined ? { maxTokens: Math.min(16384, Math.max(128, Math.round(maxTokens))) } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs: Math.min(180000, Math.max(5000, Math.round(timeoutMs))) } : {}),
    ...(seed !== undefined && seed >= 0 ? { seed: Math.floor(seed) } : {}),
  };

  if (Object.keys(patch).length === 0) {
    return { error: "导入的 JSON 中未识别到有效的采样参数（temperature / top_p / max_tokens 等）。" };
  }
  return { label, patch };
}

export function exportSamplingPresetJson(mid: string, m: LlmModelConfig): void {
  const payload = {
    name: mid,
    temperature: m.temperature ?? 0.7,
    top_p: m.topP ?? 0.95,
    frequency_penalty: m.frequencyPenalty ?? 0,
    presence_penalty: m.presencePenalty ?? 0,
    max_tokens: m.maxTokens ?? 2048,
    timeoutMs: m.timeoutMs ?? 45000,
    ...(m.seed !== undefined ? { seed: m.seed } : {}),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `worldseed-preset-${mid}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
