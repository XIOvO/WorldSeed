import { useEffect, useState } from "react";
import { api } from "../api.ts";
import type { KeyPatch, ModelTestResult, WebModelsConfig, WebModelsPublicView } from "../types.ts";
import { DecisionSettings } from "./models/DecisionSettings.tsx";
import { EmbeddingSettings } from "./models/EmbeddingSettings.tsx";
import { LlmSettingsTab } from "./models/LlmSettingsTab.tsx";
import { PromptPresetEditor } from "./PromptPresetEditor.tsx";

type ModelSubTab = "llm" | "prompts" | "decision" | "embedding";

export function ModelsPanel() {
  const [subTab, setSubTab] = useState<ModelSubTab>("llm");
  const [view, setView] = useState<WebModelsPublicView | null>(null);
  const [draft, setDraft] = useState<WebModelsConfig | null>(null);
  const [llmKeyDrafts, setLlmKeyDrafts] = useState<Record<string, string>>({});
  const [decisionKeyDraft, setDecisionKeyDraft] = useState("");
  const [embeddingKeyDraft, setEmbeddingKeyDraft] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [testResult, setTestResult] = useState<ModelTestResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .getModelsConfig()
      .then(res => {
        if (cancelled) return;
        setView(res);
        setDraft(structuredClone(res.config));
      })
      .catch(err => {
        if (!cancelled) {
          setNotice({ kind: "err", text: err instanceof Error ? err.message : "加载模型配置失败" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSave(extraKeys?: KeyPatch) {
    if (!draft || saving) return;
    setSaving(true);
    setNotice(null);
    const keys: KeyPatch = {
      llm: { ...(extraKeys?.llm ?? {}) },
      ...(extraKeys?.decision !== undefined ? { decision: extraKeys.decision } : {}),
      ...(extraKeys?.embedding !== undefined ? { embedding: extraKeys.embedding } : {}),
    };
    for (const [pid, val] of Object.entries(llmKeyDrafts)) {
      if (val.trim() && keys.llm![pid] !== null) keys.llm![pid] = val.trim();
    }
    if (decisionKeyDraft.trim() && keys.decision === undefined) keys.decision = decisionKeyDraft.trim();
    if (embeddingKeyDraft.trim() && keys.embedding === undefined) keys.embedding = embeddingKeyDraft.trim();

    try {
      const updated = (await api.saveModelsConfig(draft, keys)) as WebModelsPublicView & {
        activeRuntimeMode?: string;
        runtimeWarning?: string;
      };
      setView(updated);
      setDraft(structuredClone(updated.config));
      setLlmKeyDrafts({});
      setDecisionKeyDraft("");
      setEmbeddingKeyDraft("");
      if (updated.runtimeWarning) {
        setNotice({ kind: "err", text: `配置已保存，但 ${updated.runtimeWarning}` });
      } else if (updated.activeRuntimeMode === "model") {
        setNotice({ kind: "ok", text: "配置已保存并立即切换至真实模型（无需重启，API Key 不回显）。" });
      } else {
        setNotice({ kind: "ok", text: "配置已保存至本地并已生效（API Key 不回显）。" });
      }
    } catch (err) {
      setNotice({ kind: "err", text: `保存失败：${err instanceof Error ? err.message : "配置格式无效"}` });
    } finally {
      setSaving(false);
    }
  }

  function presetDirty(id: string) {
    return JSON.stringify(draft?.llm.models[id]) !== JSON.stringify(view?.config.llm.models[id]);
  }

  async function savePreset(id: string) {
    if (!draft || !view || saving) return;
    const model = draft.llm.models[id];
    const provider = model.provider;
    if (
      !view.config.llm.providers[provider] ||
      JSON.stringify(view.config.llm.providers[provider]) !== JSON.stringify(draft.llm.providers[provider])
    ) {
      setNotice({ kind: "err", text: "该供应商尚未保存或地址已修改。请先保存供应商配置。" });
      return;
    }
    setSaving(true);
    setSavingId(id);
    setNotice(null);
    try {
      const updated = await api.saveModelPreset(id, model);
      setView(updated);
      setDraft(
        current =>
          current && {
            ...current,
            llm: { ...current.llm, models: { ...current.llm.models, [id]: updated.config.llm.models[id] } },
          },
      );
      const warning = updated.runtimeWarning || (llmKeyDrafts[provider]?.trim() ? "新密钥仍未保存" : "");
      setNotice({ kind: warning ? "err" : "ok", text: "已单独保存 " + id + (warning ? "，" + warning : "") });
    } catch (err) {
      setNotice({ kind: "err", text: "预设 " + id + " 保存失败，请检查模型 ID 和参数。" + (err instanceof Error ? err.message : "") });
    } finally {
      setSavingId(null);
      setSaving(false);
    }
  }

  if (!draft || !view) {
    return (
      <div className="vn-models-loading">
        {notice ? <div className="vn-models-alert is-err">{notice.text}</div> : "正在读取本地模型配置…"}
      </div>
    );
  }

  const dirty =
    JSON.stringify(draft) !== JSON.stringify(view.config) ||
    Boolean(decisionKeyDraft.trim() || embeddingKeyDraft.trim() || Object.values(llmKeyDrafts).some(k => k.trim()));
  const modelIds = Object.keys(draft.llm.models);

  async function handleTest(kind: "llm" | "decision" | "embedding", preset?: string) {
    if (testing) return;
    const provider = preset && draft?.llm.models[preset]?.provider;
    const pending =
      kind === "llm" && preset && provider
        ? presetDirty(preset) ||
          !!llmKeyDrafts[provider]?.trim() ||
          JSON.stringify(draft?.llm.providers[provider]) !== JSON.stringify(view?.config.llm.providers[provider])
        : dirty;
    if (pending) {
      setNotice({ kind: "err", text: "请先保存配置，再测试连接。" });
      return;
    }
    setTesting(kind + (preset ?? ""));
    setTestResult(null);
    setNotice(null);
    try {
      setTestResult(await api.testModelConnection(kind, preset));
    } catch (err) {
      setTestResult({
        ok: false,
        kind,
        latencyMs: 0,
        detail: "",
        error: err instanceof Error ? err.message : "测试请求失败",
      });
    } finally {
      setTesting(null);
    }
  }

  return (
    <div className="vn-models-root" inert={saving || undefined}>
      {/* Remains visible while scrolling the system pane. */}
      <div className="ws-model-savebar">
        <span role="status">
          {dirty ? "有未保存的修改" : "配置已同步"}
          {notice && <small className={notice.kind === "err" ? "is-err" : ""}>{notice.text}</small>}
        </span>
        <button type="button" className="vn-models-save-btn" disabled={saving} onClick={() => void handleSave()}>
          {saving && !savingId ? "保存中…" : "保存全部配置"}
        </button>
      </div>
      <div className="vn-models-toolbar">
        <div className="vn-models-mode-group">
          <span className="vn-models-label">首选模式</span>
          <div className="vn-seg-row">
            {(
              [
                ["offline-rule", "离线规则"],
                ["offline-hybrid", "离线混合演出"],
                ["model", "真实模型"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`vn-seg-btn ${draft.activeMode === val ? "is-active" : ""}`}
                onClick={() => setDraft({ ...draft, activeMode: val })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {testResult && (
        <div className={`vn-models-alert ${testResult.ok ? "is-ok" : "is-err"}`} role="status">
          <span>
            {testResult.ok ? `✓ ${testResult.detail}` : `✕ ${testResult.error || testResult.detail}`}
            {testResult.latencyMs > 0 ? `（${testResult.latencyMs} ms）` : ""}
          </span>
        </div>
      )}

      <div className="vn-models-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "llm"}
          className={`vn-models-tab ${subTab === "llm" ? "is-active" : ""}`}
          onClick={() => setSubTab("llm")}
        >
          <span>大语言模型（LLM）</span>
          <span className="vn-models-badge">{modelIds.length} 预设</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "prompts"}
          className={`vn-models-tab ${subTab === "prompts" ? "is-active" : ""}`}
          onClick={() => setSubTab("prompts")}
        >
          <span>提示词与预设</span>
          <span className="vn-models-badge">messages</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "decision"}
          className={`vn-models-tab ${subTab === "decision" ? "is-active" : ""}`}
          onClick={() => setSubTab("decision")}
        >
          <span>决策模型（Jev）</span>
          <span className="vn-models-badge">{draft.decision.enabled ? "已启用" : "未启用"}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === "embedding"}
          className={`vn-models-tab ${subTab === "embedding" ? "is-active" : ""}`}
          onClick={() => setSubTab("embedding")}
        >
          <span>Embedding（向量召回）</span>
          <span className="vn-models-badge">{draft.embedding.enabled ? "已启用" : "未启用"}</span>
        </button>
      </div>

      {subTab === "llm" && (
        <LlmSettingsTab
          view={view}
          draft={draft}
          setDraft={setDraft}
          llmKeyDrafts={llmKeyDrafts}
          setLlmKeyDrafts={setLlmKeyDrafts}
          saving={saving}
          savingId={savingId}
          testing={testing}
          presetDirty={presetDirty}
          onSave={handleSave}
          onSavePreset={savePreset}
          onTest={handleTest}
          onNotice={setNotice}
        />
      )}

      {subTab === "prompts" && <PromptPresetEditor />}

      {subTab === "decision" && (
        <DecisionSettings
          view={view}
          draft={draft}
          setDraft={setDraft}
          testing={testing}
          handleSave={handleSave}
          handleTest={handleTest}
          keyDraft={decisionKeyDraft}
          setKeyDraft={setDecisionKeyDraft}
        />
      )}

      {subTab === "embedding" && (
        <EmbeddingSettings
          view={view}
          draft={draft}
          setDraft={setDraft}
          testing={testing}
          handleSave={handleSave}
          handleTest={handleTest}
          keyDraft={embeddingKeyDraft}
          setKeyDraft={setEmbeddingKeyDraft}
        />
      )}
    </div>
  );
}
