import type { KeyPatch, WebModelsConfig, WebModelsPublicView } from "../../types.ts";

export interface SettingsProps {
  view: WebModelsPublicView;
  draft: WebModelsConfig;
  setDraft(next: WebModelsConfig): void;
  testing: string | null;
  handleSave(keys: KeyPatch): Promise<void>;
  handleTest(kind: "decision" | "embedding"): Promise<void>;
  keyDraft: string;
  setKeyDraft(value: string): void;
}
