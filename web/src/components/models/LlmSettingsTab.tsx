import { useState, type Dispatch, type SetStateAction } from "react";
import {
  BUILTIN_SAMPLING_PRESETS,
  loadCustomSamplingPresets,
  matchesPreset,
  saveCustomSamplingPresets,
  type SamplingPreset,
} from "../../models/sampling.ts";
import type { KeyPatch, ModelTaskName, WebModelsConfig, WebModelsPublicView } from "../../types.ts";
import { ModelPicker } from "./ModelPicker.tsx";
import { ProviderPicker } from "./ProviderPicker.tsx";
import { buildSamplingPatch, exportSamplingPresetJson, parseImportedSamplingPreset } from "./samplingTransfer.ts";

const TASK_LABELS: { id: ModelTaskName; label: string; desc: string }[] = [
  { id: "character", label: "角色对话", desc: "主舞台台词、动作与手机消息" },
  { id: "summary", label: "跨日总结", desc: "L1 情节记忆与每日摘要" },
  { id: "cognition", label: "认知复查", desc: "L2 信念与关系认知检定" },
  { id: "identity", label: "人格审核", desc: "L3 核心人格连续性审核" },
  { id: "initialization", label: "首次初始化", desc: "角色首次登场档案初始化" },
  { id: "opening", label: "GM 开局", desc: "开局档案与初始场景" },
  { id: "gm", label: "GM 场景规划", desc: "行动拆解、场景调度与剧情裁定，默认沿用开局模型" },
  { id: "routing", label: "GM 回应者选择", desc: "多人交谈对象不明确时调用，默认沿用开局模型" },
  { id: "passage", label: "通行判断", desc: "场所通行与前置条件审查" },
];

export interface LlmSettingsTabProps {
  view: WebModelsPublicView;
  draft: WebModelsConfig;
  setDraft: Dispatch<SetStateAction<WebModelsConfig | null>>;
  llmKeyDrafts: Record<string, string>;
  setLlmKeyDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  saving: boolean;
  savingId: string | null;
  testing: string | null;
  presetDirty: (id: string) => boolean;
  onSave: (extraKeys?: KeyPatch) => Promise<void>;
  onSavePreset: (id: string) => Promise<void>;
  onTest: (kind: "llm" | "decision" | "embedding", preset?: string) => Promise<void>;
  onNotice: (notice: { kind: "ok" | "err"; text: string } | null) => void;
}

export function LlmSettingsTab({
  view,
  draft,
  setDraft,
  llmKeyDrafts,
  setLlmKeyDrafts,
  saving,
  savingId,
  testing,
  presetDirty,
  onSave,
  onSavePreset,
  onTest,
  onNotice,
}: LlmSettingsTabProps) {
  const [newProviderId, setNewProviderId] = useState("");
  const [newModelId, setNewModelId] = useState("");
  const [customPresets, setCustomPresets] = useState<SamplingPreset[]>(() => loadCustomSamplingPresets());
  const [presetEditorFor, setPresetEditorFor] = useState<string | null>(null);
  const [presetNameDraft, setPresetNameDraft] = useState("");

  const providerIds = Object.keys(draft.llm.providers);
  const modelIds = Object.keys(draft.llm.models);
  const allSamplingPresets = [...BUILTIN_SAMPLING_PRESETS, ...customPresets];

  const updateLlm = (patch: Partial<WebModelsConfig["llm"]>) =>
    setDraft(cur => (cur ? { ...cur, llm: { ...cur.llm, ...patch } } : cur));

  const updateProvider = (pid: string, patch: Partial<WebModelsConfig["llm"]["providers"][string]>) =>
    setDraft(cur =>
      cur
        ? {
            ...cur,
            llm: { ...cur.llm, providers: { ...cur.llm.providers, [pid]: { ...cur.llm.providers[pid], ...patch } } },
          }
        : cur,
    );

  const updateModel = (mid: string, patch: Partial<WebModelsConfig["llm"]["models"][string]>) =>
    setDraft(cur =>
      cur
        ? {
            ...cur,
            llm: { ...cur.llm, models: { ...cur.llm.models, [mid]: { ...cur.llm.models[mid], ...patch } } },
          }
        : cur,
    );

  function handleSaveCurrentAsPreset(mid: string) {
    const label = presetNameDraft.trim();
    const m = draft.llm.models[mid];
    if (!label || !m) return;
    const patch = buildSamplingPatch(m);
    const existingIdx = customPresets.findIndex(p => p.label === label);
    const next =
      existingIdx >= 0
        ? customPresets.map((p, i) => (i === existingIdx ? { ...p, patch } : p))
        : [...customPresets, { id: `custom-${Date.now()}`, label, patch }];
    setCustomPresets(next);
    saveCustomSamplingPresets(next);
    setPresetNameDraft("");
    setPresetEditorFor(null);
    onNotice({ kind: "ok", text: `已保存自定义采样预设「${label}」。` });
  }

  function handleDeleteCustomPreset(id: string) {
    const next = customPresets.filter(p => p.id !== id);
    setCustomPresets(next);
    saveCustomSamplingPresets(next);
  }

  function handleImportSamplingPreset(mid: string, file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const result = parseImportedSamplingPreset(String(reader.result ?? "{}"), file.name);
      if ("error" in result) {
        onNotice({ kind: "err", text: result.error });
        return;
      }
      const next = [
        ...customPresets.filter(p => p.label !== result.label),
        { id: `import-${Date.now()}`, label: result.label, patch: result.patch },
      ];
      setCustomPresets(next);
      saveCustomSamplingPresets(next);
      if (draft.llm.models[mid]) updateModel(mid, result.patch);
      onNotice({ kind: "ok", text: `已导入并应用采样预设「${result.label}」。` });
    };
    reader.readAsText(file);
  }

  return (
    <div className="vn-models-section-stack">
      <div className="vn-models-card">
        <div className="vn-section-head">
          <span>对话协议与预算上限</span>
        </div>
        <div className="vn-models-grid-2">
          <label className="vn-models-field">
            <span>角色输出协议</span>
            <div className="vn-seg-row">
              <button
                type="button"
                className={`vn-seg-btn ${draft.llm.protocol === "hybrid" ? "is-active" : ""}`}
                onClick={() => updateLlm({ protocol: "hybrid" })}
              >
                XML 混合演出（推荐）
              </button>
              <button
                type="button"
                className={`vn-seg-btn ${draft.llm.protocol === "json" ? "is-active" : ""}`}
                onClick={() => updateLlm({ protocol: "json" })}
              >
                标准 JSON
              </button>
            </div>
          </label>
          <label className="vn-models-field">
            <span>默认预设</span>
            <select
              className="vn-select"
              value={draft.llm.defaultModel}
              onChange={e => updateLlm({ defaultModel: e.target.value })}
            >
              {modelIds.map(id => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>
          </label>
          <label className="vn-models-field">
            <span>并发上限</span>
            <input
              type="number"
              className="vn-models-input"
              min={1}
              max={32}
              value={draft.llm.limits.concurrency ?? 2}
              onChange={e => updateLlm({ limits: { ...draft.llm.limits, concurrency: Number(e.target.value) || 1 } })}
            />
          </label>
          <label className="vn-models-field">
            <span>单会话最大调用次数</span>
            <input
              type="number"
              className="vn-models-input"
              min={1}
              max={10000}
              value={draft.llm.limits.maxCalls ?? 100}
              onChange={e => updateLlm({ limits: { ...draft.llm.limits, maxCalls: Number(e.target.value) || 1 } })}
            />
          </label>
        </div>
      </div>

      {/* Providers */}
      <div className="vn-models-card">
        <div className="vn-section-head">
          <span>供应商与接口</span>
        </div>
        <div className="vn-models-list">
          {providerIds.map(pid => {
            const p = draft.llm.providers[pid];
            const keyStatus = view.keys.llm[pid];
            const changeUrl = (baseUrl: string, template = false) => {
              if (baseUrl !== p.baseUrl) setLlmKeyDrafts(prev => ({ ...prev, [pid]: "" }));
              const defaults = template
                ? {
                    maxTokensField:
                      baseUrl === "https://api.openai.com/v1" ||
                      (baseUrl.endsWith("/openai/v1") && baseUrl.includes(".openai.azure.com/"))
                        ? ("max_completion_tokens" as const)
                        : ("max_tokens" as const),
                    streamUsage: !baseUrl.startsWith("http://"),
                  }
                : {};
              updateProvider(pid, { ...defaults, baseUrl });
            };
            return (
              <div key={pid} className="vn-models-item">
                <div className="vn-models-item-head">
                  <strong>{pid}</strong>
                  <div className="vn-models-item-actions">
                    {keyStatus?.hasKey && <span className="vn-models-key-ok">已配置 {keyStatus.hint}</span>}
                    {keyStatus?.hasKey && (
                      <button
                        type="button"
                        className="vn-models-mini-btn"
                        onClick={() => void onSave({ llm: { [pid]: null } })}
                      >
                        清除 Key
                      </button>
                    )}
                    {providerIds.length > 1 && (
                      <button
                        type="button"
                        className="vn-models-mini-btn is-danger"
                        onClick={() => {
                          const nextProviders = { ...draft.llm.providers };
                          delete nextProviders[pid];
                          setLlmKeyDrafts(prev => ({ ...prev, [pid]: "" }));
                          updateLlm({ providers: nextProviders });
                        }}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
                <ProviderPicker url={p.baseUrl} onPick={url => changeUrl(url, true)} />
                <div className="vn-models-grid-2">
                  <label className="vn-models-field">
                    <span>Base URL（不含 /chat/completions）</span>
                    <input
                      className="vn-models-input"
                      value={p.baseUrl}
                      placeholder="https://api.openai.com/v1"
                      onChange={e => changeUrl(e.target.value)}
                    />
                  </label>
                  <label className="vn-models-field">
                    <span>API Key（留空保持不变）</span>
                    <input
                      type="password"
                      className="vn-models-input"
                      value={llmKeyDrafts[pid] ?? ""}
                      placeholder={keyStatus?.hasKey ? "已保存，输入新值可覆盖" : "sk-..."}
                      onChange={e => setLlmKeyDrafts(prev => ({ ...prev, [pid]: e.target.value }))}
                    />
                  </label>
                  <label className="vn-models-field">
                    <span>Max Tokens 字段兼容</span>
                    <select
                      className="vn-select"
                      value={p.maxTokensField ?? "max_tokens"}
                      onChange={e =>
                        updateProvider(pid, {
                          maxTokensField: e.target.value as "max_tokens" | "max_completion_tokens",
                        })
                      }
                    >
                      <option value="max_tokens">max_tokens（DeepSeek / Qwen / 通用）</option>
                      <option value="max_completion_tokens">max_completion_tokens（OpenAI 新模型）</option>
                    </select>
                  </label>
                  <label className="vn-models-field vn-models-check-field">
                    <span>流式用量回传（stream_options）</span>
                    <div className="vn-models-check-row">
                      <input
                        type="checkbox"
                        checked={p.streamUsage ?? true}
                        onChange={e => updateProvider(pid, { streamUsage: e.target.checked })}
                      />
                      <small>部分第三方中转若报 400 可关闭</small>
                    </div>
                  </label>
                </div>
              </div>
            );
          })}
        </div>
        <div className="vn-models-add-row">
          <input
            className="vn-models-input"
            placeholder="新增供应商名称（如 deepseek / openrouter）"
            value={newProviderId}
            onChange={e => setNewProviderId(e.target.value)}
          />
          <button
            type="button"
            className="vn-models-mini-btn"
            onClick={() => {
              const id = newProviderId.trim();
              if (!id || draft.llm.providers[id]) return;
              updateProvider(id, {
                baseUrl: "https://api.openai.com/v1",
                maxTokensField: "max_tokens",
                streamUsage: true,
              });
              setNewProviderId("");
            }}
          >
            ＋ 添加供应商
          </button>
        </div>
      </div>

      {/* Model Presets */}
      <div className="vn-models-card">
        <div className="vn-section-head">
          <span>模型预设与连通性测试</span>
        </div>
        <div className="vn-models-list">
          {modelIds.map(mid => {
            const m = draft.llm.models[mid];
            return (
              <div key={mid} className="vn-models-item">
                <div className="vn-models-item-head">
                  <strong>{mid} <small>{presetDirty(mid) ? "未保存" : "已保存"}</small></strong>
                  <div className="vn-models-item-actions">
                    <button
                      type="button"
                      className="vn-models-mini-btn"
                      aria-label={`保存此预设 ${mid}`}
                      disabled={saving || Boolean(testing)}
                      onClick={() => void onSavePreset(mid)}
                    >
                      {savingId === mid ? "保存中…" : "保存此预设"}
                    </button>
                    <button
                      type="button"
                      className="vn-models-mini-btn"
                      disabled={Boolean(testing)}
                      onClick={() => void onTest("llm", mid)}
                    >
                      {testing === `llm${mid}` ? "测试中…" : "测试连接"}
                    </button>
                    {modelIds.length > 1 && (
                      <button
                        type="button"
                        className="vn-models-mini-btn is-danger"
                        onClick={() => {
                          const nextModels = { ...draft.llm.models };
                          delete nextModels[mid];
                          updateLlm({ models: nextModels });
                        }}
                      >
                        删除
                      </button>
                    )}
                  </div>
                </div>
                <div className="vn-models-grid-4">
                  <label className="vn-models-field">
                    <span>供应商</span>
                    <select
                      className="vn-select"
                      value={m.provider}
                      onChange={e => updateModel(mid, { provider: e.target.value })}
                    >
                      {providerIds.map(pid => (
                        <option key={pid} value={pid}>{pid}</option>
                      ))}
                    </select>
                  </label>
                  <label className="vn-models-field">
                    <span>模型 ID</span>
                    <input
                      className="vn-models-input"
                      value={m.model}
                      onChange={e => updateModel(mid, { model: e.target.value })}
                    />
                  </label>
                  <ModelPicker
                    kind="llm"
                    provider={m.provider}
                    baseUrl={draft.llm.providers[m.provider]?.baseUrl ?? ""}
                    savedUrl={view.config.llm.providers[m.provider]?.baseUrl}
                    saved={Boolean(view.keys.llm[m.provider]?.hasKey)}
                    secret={llmKeyDrafts[m.provider] ?? ""}
                    value={m.model}
                    onSelect={model => updateModel(mid, { model })}
                  />
                  <label className="vn-models-field">
                    <span>上下文窗口</span>
                    <input
                      type="number"
                      className="vn-models-input"
                      min={8192}
                      value={m.contextWindow}
                      onChange={e => updateModel(mid, { contextWindow: Number(e.target.value) || 32768 })}
                    />
                  </label>
                  <label className="vn-models-field">
                    <span>Max Tokens（最大输出）</span>
                    <input
                      type="number"
                      className="vn-models-input"
                      min={128}
                      max={16384}
                      value={m.maxTokens ?? 2048}
                      onChange={e =>
                        updateModel(mid, {
                          maxTokens: Math.min(16384, Math.max(128, Number(e.target.value) || 2048)),
                        })
                      }
                    />
                  </label>
                </div>

                {/* Customizable Sampling Presets (Save / Delete / Import / Export) */}
                <div className="vn-models-preset-bar">
                  <div className="vn-models-preset-top">
                    <span className="vn-models-preset-label">采样预设（可自定义 / 导入酒馆 JSON）</span>
                    <div className="vn-models-preset-ops">
                      <button
                        type="button"
                        className="vn-models-mini-btn"
                        onClick={() => {
                          setPresetEditorFor(presetEditorFor === mid ? null : mid);
                          setPresetNameDraft("");
                        }}
                      >
                        ＋ 存为预设
                      </button>
                      <label className="vn-models-mini-btn vn-models-import-btn">
                        导入 JSON
                        <input
                          type="file"
                          accept=".json,application/json"
                          hidden
                          onChange={e => {
                            const file = e.target.files?.[0];
                            if (file) handleImportSamplingPreset(mid, file);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="vn-models-mini-btn"
                        onClick={() => exportSamplingPresetJson(mid, m)}
                      >
                        导出
                      </button>
                    </div>
                  </div>

                  {presetEditorFor === mid && (
                    <div className="vn-models-preset-save-row">
                      <input
                        className="vn-models-input"
                        placeholder="输入自定义预设名称（同名将覆盖）"
                        value={presetNameDraft}
                        onChange={e => setPresetNameDraft(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleSaveCurrentAsPreset(mid);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="vn-models-mini-btn"
                        disabled={!presetNameDraft.trim()}
                        onClick={() => handleSaveCurrentAsPreset(mid)}
                      >
                        确认保存
                      </button>
                    </div>
                  )}

                  <div className="vn-models-preset-pills">
                    {allSamplingPresets.map(sp => {
                      const active = matchesPreset(m, sp.patch);
                      return (
                        <span key={sp.id} className={`vn-models-preset-chip ${active ? "is-active" : ""}`}>
                          <button
                            type="button"
                            className="vn-models-preset-pill"
                            title={
                              sp.tip ??
                              `T=${sp.patch.temperature ?? 0.7} · TopP=${sp.patch.topP ?? 0.95} · Max=${sp.patch.maxTokens ?? 2048}`
                            }
                            onClick={() => updateModel(mid, sp.patch)}
                          >
                            {sp.label}
                          </button>
                          {!sp.builtin && (
                            <button
                              type="button"
                              className="vn-models-preset-del"
                              aria-label={`删除预设 ${sp.label}`}
                              title="删除此自定义预设"
                              onClick={() => handleDeleteCustomPreset(sp.id)}
                            >
                              ×
                            </button>
                          )}
                        </span>
                      );
                    })}
                  </div>
                </div>

                {/* Sampling Sliders & Extra Request Params */}
                <div className="vn-models-sampling-grid">
                  <label className="vn-models-slider-field">
                    <div className="vn-models-slider-head">
                      <span>温度 (Temperature)</span>
                      <strong>{(m.temperature ?? 0.7).toFixed(2)}</strong>
                    </div>
                    <input
                      type="range"
                      className="vn-models-range"
                      min={0}
                      max={2}
                      step={0.02}
                      value={m.temperature ?? 0.7}
                      onChange={e => updateModel(mid, { temperature: Number(e.target.value) })}
                    />
                  </label>
                  <label className="vn-models-slider-field">
                    <div className="vn-models-slider-head">
                      <span>核采样 (Top P)</span>
                      <strong>{(m.topP ?? 0.95).toFixed(2)}</strong>
                    </div>
                    <input
                      type="range"
                      className="vn-models-range"
                      min={0.05}
                      max={1}
                      step={0.01}
                      value={m.topP ?? 0.95}
                      onChange={e => updateModel(mid, { topP: Number(e.target.value) })}
                    />
                  </label>
                  <label className="vn-models-slider-field">
                    <div className="vn-models-slider-head">
                      <span>频率惩罚 (Freq Penalty)</span>
                      <strong>{(m.frequencyPenalty ?? 0).toFixed(2)}</strong>
                    </div>
                    <input
                      type="range"
                      className="vn-models-range"
                      min={-2}
                      max={2}
                      step={0.05}
                      value={m.frequencyPenalty ?? 0}
                      onChange={e => updateModel(mid, { frequencyPenalty: Number(e.target.value) })}
                    />
                  </label>
                  <label className="vn-models-slider-field">
                    <div className="vn-models-slider-head">
                      <span>存在惩罚 (Pres Penalty)</span>
                      <strong>{(m.presencePenalty ?? 0).toFixed(2)}</strong>
                    </div>
                    <input
                      type="range"
                      className="vn-models-range"
                      min={-2}
                      max={2}
                      step={0.05}
                      value={m.presencePenalty ?? 0}
                      onChange={e => updateModel(mid, { presencePenalty: Number(e.target.value) })}
                    />
                  </label>
                  <label className="vn-models-field">
                    <span>请求超时（秒，5–180）</span>
                    <input
                      type="number"
                      className="vn-models-input"
                      min={5}
                      max={180}
                      value={Math.round((m.timeoutMs ?? 45000) / 1000)}
                      onChange={e => {
                        const sec = Math.min(180, Math.max(5, Number(e.target.value) || 45));
                        updateModel(mid, { timeoutMs: sec * 1000 });
                      }}
                    />
                  </label>
                  <label className="vn-models-field">
                    <span>固定种子 Seed（留空随机）</span>
                    <input
                      type="number"
                      className="vn-models-input"
                      min={0}
                      placeholder="留空为随机"
                      value={m.seed ?? ""}
                      onChange={e => {
                        const raw = e.target.value.trim();
                        if (!raw) {
                          const next = { ...m };
                          delete next.seed;
                          setDraft(cur =>
                            cur ? { ...cur, llm: { ...cur.llm, models: { ...cur.llm.models, [mid]: next } } } : cur,
                          );
                        } else {
                          updateModel(mid, { seed: Math.max(0, Math.floor(Number(raw) || 0)) });
                        }
                      }}
                    />
                  </label>
                </div>
              </div>
            );
          })}
        </div>
        <div className="vn-models-add-row">
          <input
            className="vn-models-input"
            placeholder="新增预设名称（如 fast / reasoning）"
            value={newModelId}
            onChange={e => setNewModelId(e.target.value)}
          />
          <button
            type="button"
            className="vn-models-mini-btn"
            onClick={() => {
              const id = newModelId.trim();
              if (!id || draft.llm.models[id] || providerIds.length === 0) return;
              updateModel(id, {
                provider: providerIds[0],
                model: "gpt-4o-mini",
                contextWindow: 32768,
                maxTokens: 2048,
                timeoutMs: 30000,
              });
              setNewModelId("");
            }}
          >
            ＋ 添加预设
          </button>
        </div>
      </div>

      {/* Per-Task Routing */}
      <div className="vn-models-card">
        <div className="vn-section-head">
          <span>按任务分配模型</span>
        </div>
        <div className="vn-models-task-list">
          {TASK_LABELS.map(t => (
            <div key={t.id} className="vn-models-task-row">
              <div>
                <div className="vn-models-task-title">{t.label}</div>
                <div className="vn-models-task-desc">{t.desc}</div>
              </div>
              <select
                className="vn-select"
                value={draft.llm.tasks[t.id] ?? (t.id === "gm" || t.id === "routing" ? "" : draft.llm.defaultModel)}
                onChange={e => {
                  const tasks = { ...draft.llm.tasks };
                  if (e.target.value) tasks[t.id] = e.target.value;
                  else delete tasks[t.id];
                  updateLlm({ tasks });
                }}
              >
                {(t.id === "gm" || t.id === "routing") && (
                  <option value="">沿用开局 · {draft.llm.tasks.opening ?? draft.llm.defaultModel}</option>
                )}
                {modelIds.map(mid => (
                  <option key={mid} value={mid}>{mid}</option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
