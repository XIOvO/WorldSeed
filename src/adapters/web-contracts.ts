/**
 * Pure-type contracts for model settings and prompt presets shared between backend and frontend.
 * Keep free of Node/runtime imports.
 */

export type ModelTaskName =
  | "character"
  | "summary"
  | "cognition"
  | "identity"
  | "initialization"
  | "opening"
  | "gm"
  | "routing"
  | "passage";

export interface LlmProviderConfig {
  baseUrl: string;
  maxTokensField?: "max_tokens" | "max_completion_tokens";
  streamUsage?: boolean;
}

export interface LlmModelConfig {
  provider: string;
  model: string;
  contextWindow: number;
  maxTokens?: number;
  timeoutMs?: number;
  temperature?: number;
  topP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  seed?: number;
}

export interface WebModelsConfig {
  activeMode: "offline-rule" | "offline-hybrid" | "model";
  llm: {
    protocol: "hybrid" | "json";
    providers: Record<string, LlmProviderConfig>;
    models: Record<string, LlmModelConfig>;
    defaultModel: string;
    tasks: Partial<Record<ModelTaskName, string>>;
    limits: {
      concurrency?: number;
      maxQueued?: number;
      maxCalls?: number;
      budgetUsd?: number;
      budgetCny?: number;
    };
  };
  decision: {
    enabled: boolean;
    supplier: "typesafe" | "jevmodel";
    model: string;
    timeoutMs: number;
    useForIntent: boolean;
    useForPlot?: boolean;
    useForRerank: boolean;
    maxCalls: number;
    budgetUsd: number;
  };
  embedding: {
    enabled: boolean;
    baseUrl: string;
    model: string;
    dimensions: number;
    requestDimensions: boolean;
    timeoutMs: number;
    vectorBackend: "exact" | "auto" | "usearch";
    graphRecall: boolean;
  };
}

export interface KeyStatus {
  hasKey: boolean;
  hint: string | null;
}

export interface WebModelsPublicView {
  config: WebModelsConfig;
  keys: {
    llm: Record<string, KeyStatus>;
    decision: KeyStatus;
    embedding: KeyStatus;
  };
}

export interface KeyPatch {
  llm?: Record<string, string | null>;
  decision?: string | null;
  embedding?: string | null;
}

export interface PromptDirective {
  id: string;
  content: string;
  priority?: number;
  enabled?: boolean;
  role?: "system" | "developer";
  task?: ModelTaskName | string;
}

export interface PromptLayoutConfig {
  mode: "legacy" | "messages";
  instructions?: PromptDirective[];
  mergeConsecutiveUsers?: boolean;
  historyLines?: number;
  wrapHistoryReply?: boolean;
  sendInstructions?: boolean;
}

export interface SavedPromptPreset {
  id: string;
  name: string;
  description: string;
  builtin?: boolean;
  layout: PromptLayoutConfig;
}

export interface PromptPresetsView {
  active: PromptLayoutConfig;
  activePresetId: string | null;
  presets: SavedPromptPreset[];
}
