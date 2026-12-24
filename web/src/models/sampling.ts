import { worldPresets } from "../worlds/current.ts";
import type { WebModelsConfig } from "../types.ts";
export interface SamplingPreset {
  id: string;
  label: string;
  tip?: string;
  builtin?: boolean;
  patch: {
    temperature?: number;
    topP?: number;
    frequencyPenalty?: number;
    presencePenalty?: number;
    maxTokens?: number;
    timeoutMs?: number;
    seed?: number;
  };
}

const CUSTOM_PRESETS_KEY = "worldseed.samplingPresets.v1";

export const BUILTIN_SAMPLING_PRESETS: SamplingPreset[] = [
  ...worldPresets,
  {
    id: "strict-logic",
    label: "严谨分析/总结",
    tip: "适合跨日总结、认知复查与人格审核",
    builtin: true,
    patch: { temperature: 0.25, topP: 0.85, frequencyPenalty: 0, presencePenalty: 0, maxTokens: 2048, timeoutMs: 45000 },
  },
  {
    id: "creative",
    label: "高张力发散",
    tip: "更丰富的措辞变化与戏剧张力",
    builtin: true,
    patch: { temperature: 1.0, topP: 0.95, frequencyPenalty: 0.25, presencePenalty: 0.2, maxTokens: 3072, timeoutMs: 60000 },
  },
  {
    id: "reasoning",
    label: "思考模型(R1/Qwen3)",
    tip: "预留充足思考链输出长度与 120s 超时",
    builtin: true,
    patch: { temperature: 0.6, topP: 0.95, frequencyPenalty: 0, presencePenalty: 0, maxTokens: 8192, timeoutMs: 120000 },
  },
];

export function loadCustomSamplingPresets(): SamplingPreset[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is SamplingPreset =>
        Boolean(p && typeof p.id === "string" && typeof p.label === "string" && p.patch && typeof p.patch === "object"),
    );
  } catch {
    return [];
  }
}

export function saveCustomSamplingPresets(list: SamplingPreset[]) {
  try {
    window.localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors.
  }
}

export function matchesPreset(
  m: WebModelsConfig["llm"]["models"][string],
  p: SamplingPreset["patch"],
): boolean {
  const eq = (a: number | undefined, b: number | undefined, fb: number) =>
    Math.abs((a ?? fb) - (b ?? fb)) < 0.005;
  return (
    eq(m.temperature, p.temperature, 0.7) &&
    eq(m.topP, p.topP, 0.95) &&
    eq(m.frequencyPenalty, p.frequencyPenalty, 0) &&
    eq(m.presencePenalty, p.presencePenalty, 0) &&
    (m.maxTokens ?? 2048) === (p.maxTokens ?? 2048)
  );
}

