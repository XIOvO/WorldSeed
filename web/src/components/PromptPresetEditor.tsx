import { useEffect, useMemo, useState } from "react";
import { api } from "../api.ts";
import type {
  ModelTaskName,
  PromptDirective,
  PromptLayoutConfig,
  PromptPresetsResponse,
  SavedPromptPreset,
} from "../types.ts";
import {
  MACROS,
  TASK_OPTIONS,
  buildPromptPreview,
  cleanLayoutForApi,
  exportPromptPresetJson,
  parseImportedPromptPreset,
  validateClientLayout,
} from "./models/promptPresetUtils.ts";

export function PromptPresetEditor() {
  const [data, setData] = useState<PromptPresetsResponse | null>(null);
  const [layout, setLayout] = useState<PromptLayoutConfig>({ mode: "messages", instructions: [] });
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showSaveAs, setShowSaveAs] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [previewTask, setPreviewTask] = useState<ModelTaskName>("character");
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [presetName, setPresetName] = useState("");
  const [presetDesc, setPresetDesc] = useState("");
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .getPrompts()
      .then(res => {
        if (cancelled) return;
        setData(res);
        setLayout(structuredClone(res.active));
        setSelectedPresetId(res.activePresetId);
      })
      .catch(err => {
        if (!cancelled) {
          setNotice({ kind: "err", text: err instanceof Error ? err.message : "加载提示词预设失败" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const clientError = useMemo(() => validateClientLayout(layout), [layout]);

  async function handleApply(targetLayout = layout, presetId = selectedPresetId, customMsg?: string) {
    const err = validateClientLayout(targetLayout);
    if (err) {
      setNotice({ kind: "err", text: err });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.applyPromptLayout(cleanLayoutForApi(targetLayout), presetId);
      setData(updated);
      setLayout(structuredClone(updated.active));
      setSelectedPresetId(updated.activePresetId);
      setNotice({
        kind: "ok",
        text:
          customMsg ??
          (updated.appliedLive
            ? "提示词配置已校验保存，并已即时生效到当前运行中的模型会话。"
            : "提示词配置已校验并持久化到本地（data/prompt-presets.json），切换真实模型后自动生效。"),
      });
    } catch (e) {
      setNotice({
        kind: "err",
        text: `校验或保存失败：${e instanceof Error ? e.message : "配置格式无效"}`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePreset() {
    const name = presetName.trim();
    if (!name) return;
    const err = validateClientLayout(layout);
    if (err) {
      setNotice({ kind: "err", text: err });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.savePromptPreset({
        name,
        description: presetDesc.trim(),
        layout: cleanLayoutForApi(layout),
        apply: true,
      });
      setData(updated);
      setLayout(structuredClone(updated.active));
      setSelectedPresetId(updated.activePresetId);
      setShowSaveAs(false);
      setPresetName("");
      setPresetDesc("");
      setNotice({ kind: "ok", text: `已保存预设「${name}」至本地并即时应用。` });
    } catch (e) {
      setNotice({ kind: "err", text: `保存预设失败：${e instanceof Error ? e.message : "无效格式"}` });
    } finally {
      setSaving(false);
    }
  }

  async function handleDuplicatePreset(preset: SavedPromptPreset) {
    setSaving(true);
    setNotice(null);
    try {
      const copyName = `${preset.name} 副本`;
      const updated = await api.savePromptPreset({
        name: copyName,
        description: preset.description,
        layout: cleanLayoutForApi(preset.layout),
        apply: true,
      });
      setData(updated);
      setLayout(structuredClone(updated.active));
      setSelectedPresetId(updated.activePresetId);
      setNotice({ kind: "ok", text: `已复制预设为「${copyName}」并切换为当前配置。` });
    } catch (e) {
      setNotice({ kind: "err", text: `复制失败：${e instanceof Error ? e.message : "操作失败"}` });
    } finally {
      setSaving(false);
    }
  }

  async function handleResetDefault() {
    const def = data?.presets.find(p => p.id === "oregairu-messages") ?? data?.presets[0];
    if (!def) return;
    setLayout(structuredClone(def.layout));
    setSelectedPresetId(def.id);
    await handleApply(def.layout, def.id, `已恢复默认预设「${def.name}」并即时生效。`);
  }

  async function handleDeletePreset(id: string) {
    setSaving(true);
    setNotice(null);
    try {
      const updated = await api.deletePromptPreset(id);
      setData(updated);
      if (selectedPresetId === id) setSelectedPresetId(null);
      setNotice({ kind: "ok", text: "已删除自定义提示词预设。" });
    } catch (e) {
      setNotice({ kind: "err", text: `删除失败：${e instanceof Error ? e.message : "操作失败"}` });
    } finally {
      setSaving(false);
    }
  }

  function handleImportFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const result = parseImportedPromptPreset(String(reader.result ?? "{}"), file.name);
      if ("error" in result) {
        setNotice({ kind: "err", text: result.error });
        return;
      }
      setLayout(structuredClone(result.layout));
      setSelectedPresetId(null);
      setShowSaveAs(true);
      setPresetName(result.name);
      setNotice({ kind: "ok", text: "已载入 JSON，请检查后点击「校验并即时生效」或「存为新预设」。" });
    };
    reader.readAsText(file, "utf-8");
  }

  function handleExportJson() {
    const name = data?.presets.find(p => p.id === selectedPresetId)?.name ?? "custom-prompt-layout";
    exportPromptPresetJson(name, layout);
  }

  function updateDirective(idx: number, patch: Partial<PromptDirective>) {
    const next = [...(layout.instructions ?? [])];
    next[idx] = { ...next[idx], ...patch };
    setLayout({ ...layout, instructions: next });
    setSelectedPresetId(null);
  }

  function addDirective() {
    const list = layout.instructions ?? [];
    const nextId = `rule-${list.length + 1}`;
    const minPrio = list.reduce((min, d) => Math.min(min, d.priority ?? 0), 100);
    setLayout({
      ...layout,
      instructions: [
        ...list,
        {
          id: nextId,
          task: "character",
          role: "system",
          priority: Math.max(0, minPrio - 10),
          enabled: true,
          content: "你正在扮演{{char}}，请自然地表现自己的性格、情绪与个人偏好。",
        },
      ],
    });
    setSelectedPresetId(null);
  }

  function removeDirective(idx: number) {
    const next = (layout.instructions ?? []).filter((_, i) => i !== idx);
    setLayout({ ...layout, instructions: next });
    setSelectedPresetId(null);
  }

  function reorderDirective(from: number, to: number) {
    if (from === to) return;
    const list = [...(layout.instructions ?? [])];
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    // Reassign descending priorities so runtime order matches visual order exactly
    const base = Math.max(100, list.length * 10);
    const reindexed = list.map((item, i) => ({ ...item, priority: base - i * 10 }));
    setLayout({ ...layout, instructions: reindexed });
    setSelectedPresetId(null);
  }

  const previewMessages = useMemo(() => buildPromptPreview(layout, previewTask), [layout, previewTask]);

  if (!data) {
    return <div className="vn-models-loading">正在读取本地提示词预设…</div>;
  }

  const instructions = layout.instructions ?? [];

  return (
    <div className="vn-models-section-stack">
      {notice && (
        <div className={`vn-models-alert ${notice.kind === "ok" ? "is-ok" : "is-err"}`} role="status">
          {notice.text}
        </div>
      )}

      {/* Preset Selector & Persistence Toolbar */}
      <div className="vn-models-card">
        <div className="vn-section-head">
          <span>本地预设库（持久化至 data/prompt-presets.json）</span>
          <div className="vn-models-preset-ops">
            <button type="button" className="vn-models-mini-btn" onClick={() => setShowSaveAs(s => !s)}>
              ＋ 新建/另存
            </button>
            <label className="vn-models-mini-btn vn-models-import-btn">
              导入 JSON
              <input
                type="file"
                accept=".json,application/json"
                hidden
                onChange={e => {
                  const f = e.target.files?.[0];
                  if (f) handleImportFile(f);
                  e.target.value = "";
                }}
              />
            </label>
            <button type="button" className="vn-models-mini-btn" onClick={handleExportJson}>
              导出
            </button>
            <button
              type="button"
              className="vn-models-mini-btn"
              disabled={saving}
              onClick={() => void handleResetDefault()}
            >
              恢复默认
            </button>
          </div>
        </div>

        <div className="vn-prompt-preset-grid">
          {data.presets.map(p => {
            const active = selectedPresetId === p.id;
            return (
              <div key={p.id} className={`vn-prompt-preset-card ${active ? "is-active" : ""}`}>
                <button
                  type="button"
                  className="vn-prompt-preset-body"
                  onClick={() => {
                    setLayout(structuredClone(p.layout));
                    setSelectedPresetId(p.id);
                    void handleApply(p.layout, p.id);
                  }}
                >
                  <div className="vn-prompt-preset-head">
                    <strong>{p.name}</strong>
                    <span className="vn-models-badge">
                      {p.layout.mode === "messages"
                        ? `messages · ${(p.layout.instructions ?? []).length} 条`
                        : "legacy"}
                    </span>
                  </div>
                  {p.description && <p className="vn-prompt-preset-desc">{p.description}</p>}
                </button>
                <div className="vn-prompt-preset-side">
                  <button
                    type="button"
                    className="vn-prompt-preset-act"
                    disabled={saving}
                    title="复制为新预设"
                    onClick={() => void handleDuplicatePreset(p)}
                  >
                    复制
                  </button>
                  {!p.builtin && (
                    <button
                      type="button"
                      className="vn-prompt-preset-del"
                      disabled={saving}
                      title="删除此预设"
                      onClick={() => void handleDeletePreset(p.id)}
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {showSaveAs && (
          <div className="vn-prompt-saveas-box">
            <div className="vn-models-grid-2">
              <label className="vn-models-field">
                <span>预设名称（同名自动覆盖）</span>
                <input
                  className="vn-models-input"
                  placeholder="例如：雪乃高还原微调"
                  value={presetName}
                  onChange={e => setPresetName(e.target.value)}
                />
              </label>
              <label className="vn-models-field">
                <span>简短说明（可选）</span>
                <input
                  className="vn-models-input"
                  placeholder="说明该预设的适用模型或文风特点"
                  value={presetDesc}
                  onChange={e => setPresetDesc(e.target.value)}
                />
              </label>
            </div>
            <div className="vn-prompt-saveas-actions">
              <button type="button" className="vn-models-mini-btn" onClick={() => setShowSaveAs(false)}>
                取消
              </button>
              <button
                type="button"
                className="vn-models-save-btn"
                disabled={saving || !presetName.trim() || Boolean(clientError)}
                onClick={() => void handleSavePreset()}
              >
                保存并应用
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Mode & Compatibility Switches */}
      <div className="vn-models-card">
        <div className="vn-section-head">
          <span>消息结构模式与兼容性</span>
          <div className="vn-models-preset-ops">
            <button
              type="button"
              className="vn-models-mini-btn"
              onClick={() => setShowPreview(v => !v)}
            >
              {showPreview ? "收起预览" : "预览最终提示词"}
            </button>
            <button
              type="button"
              className="vn-models-save-btn"
              disabled={saving || Boolean(clientError)}
              onClick={() => void handleApply()}
            >
              {saving ? "应用中…" : "校验并即时生效"}
            </button>
          </div>
        </div>

        <div className="vn-models-grid-2">
          <label className="vn-models-field">
            <span>输入消息模式</span>
            <div className="vn-seg-row">
              <button
                type="button"
                className={`vn-seg-btn ${layout.mode === "messages" ? "is-active" : ""}`}
                onClick={() => {
                  setLayout({ ...layout, mode: "messages", instructions: layout.instructions ?? [] });
                  setSelectedPresetId(null);
                }}
              >
                messages（多轮原生・推荐）
              </button>
              <button
                type="button"
                className={`vn-seg-btn ${layout.mode === "legacy" ? "is-active" : ""}`}
                onClick={() => {
                  setLayout({ mode: "legacy", historyLines: layout.historyLines });
                  setSelectedPresetId(null);
                }}
              >
                legacy（旧版单轮）
              </button>
            </div>
          </label>

          <label className="vn-prompt-compat-col">
            <span>即时上下文（发言条数）</span>
            <input type="number" min={1} max={128} step={1}
              value={layout.historyLines === 0 ? "" : layout.historyLines ?? 32}
              onChange={e => {
                setLayout({ ...layout, historyLines: Number(e.target.value) });
                setSelectedPresetId(null);
              }} />
            <small>1–128，默认 32。玩家和角色各说一句算两条。只取当前地点该角色听到的发言，超长时优先保留最近内容。随提示词预设保存。</small>
          </label>
          {layout.mode === "messages" && (
            <div className="vn-prompt-compat-col">
              <label className="vn-models-check-row">
                <input
                  type="checkbox"
                  checked={layout.sendInstructions !== false}
                  onChange={e => {
                    setLayout({ ...layout, sendInstructions: e.target.checked });
                    setSelectedPresetId(null);
                  }}
                />
                <span>启用发送当前预设指令（关闭后仅发系统契约与对话上下文）</span>
              </label>
              <label className="vn-models-check-row">
                <input
                  type="checkbox"
                  checked={Boolean(layout.mergeConsecutiveUsers)}
                  onChange={e => {
                    setLayout({ ...layout, mergeConsecutiveUsers: e.target.checked });
                    setSelectedPresetId(null);
                  }}
                />
                <span>合并相邻 user 消息（适配 Claude / 严格交替中转）</span>
              </label>
              <label className="vn-models-check-row">
                <input
                  type="checkbox"
                  checked={Boolean(layout.wrapHistoryReply)}
                  onChange={e => {
                    setLayout({ ...layout, wrapHistoryReply: e.target.checked });
                    setSelectedPresetId(null);
                  }}
                />
                <span>历史 assistant 补齐 &lt;reply&gt; 包装（防中小模型漏标签）</span>
              </label>
            </div>
          )}
        </div>

        {clientError && <div className="vn-models-alert is-err">{clientError}</div>}

        {/* Live Final Prompt Preview */}
        {showPreview && (
          <div className="vn-prompt-preview-box">
            <div className="vn-prompt-preview-head">
              <strong>编排示例 · 场景对话最多 {layout.historyLines ?? 32} 条（仅示意一轮，实发见开发者面板）</strong>
              <select
                className="vn-select vn-prompt-select"
                value={previewTask}
                onChange={e => setPreviewTask(e.target.value as ModelTaskName)}
              >
                {TASK_OPTIONS.filter(o => o.value).map(o => (
                  <option key={o.value} value={o.value}>
                    预览任务：{o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="vn-prompt-preview-list">
              {previewMessages.map((m, i) => (
                <div key={i} className="vn-prompt-preview-item">
                  <div className="vn-prompt-preview-meta">
                    <span className={`vn-prompt-role-badge is-${m.role}`}>{m.role}</span>
                    <span>{m.tag}</span>
                  </div>
                  <div className="vn-prompt-preview-text">{m.content}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Multi-Entry Prompt Directives Editor (Draggable) */}
      {layout.mode === "messages" && (
        <div className="vn-models-card">
          <div className="vn-section-head">
            <span>自由编辑区：风格・节奏・动作・还原度（支持拖动 ⋮⋮ 调整顺序）</span>
            <button type="button" className="vn-models-mini-btn" onClick={addDirective}>
              ＋ 新增条目
            </button>
          </div>

          {instructions.length === 0 ? (
            <div className="vn-models-empty">当前没有自定义提示词条目，将仅使用引擎内置协议与上下文。</div>
          ) : (
            <div className="vn-prompt-list">
              {instructions.map((d, idx) => (
                <div
                  key={`${d.id}-${idx}`}
                  draggable
                  onDragStart={() => setDragIndex(idx)}
                  onDragOver={e => {
                    e.preventDefault();
                    if (dragOverIndex !== idx) setDragOverIndex(idx);
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    if (dragIndex !== null && dragIndex !== idx) reorderDirective(dragIndex, idx);
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  onDragEnd={() => {
                    setDragIndex(null);
                    setDragOverIndex(null);
                  }}
                  className={`vn-prompt-row ${d.enabled === false ? "is-disabled" : ""} ${dragOverIndex === idx ? "is-drag-over" : ""}`}
                >
                  <div className="vn-prompt-row-head">
                    <span className="vn-prompt-drag-handle" title="拖动调整条目顺序">
                      ⋮⋮
                    </span>
                    <label className="vn-prompt-enable">
                      <input
                        type="checkbox"
                        checked={d.enabled !== false}
                        onChange={e => updateDirective(idx, { enabled: e.target.checked })}
                      />
                      <span>启用</span>
                    </label>
                    <input
                      className="vn-models-input vn-prompt-id-input"
                      value={d.id}
                      placeholder="条目 ID"
                      onChange={e => updateDirective(idx, { id: e.target.value })}
                    />
                    <select
                      className="vn-select vn-prompt-select"
                      value={d.task ?? ""}
                      onChange={e =>
                        updateDirective(idx, {
                          task: (e.target.value || undefined) as ModelTaskName | undefined,
                        })
                      }
                    >
                      {TASK_OPTIONS.map(o => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    <select
                      className="vn-select vn-prompt-role-select"
                      value={d.role ?? "system"}
                      onChange={e =>
                        updateDirective(idx, { role: e.target.value as "system" | "developer" })
                      }
                    >
                      <option value="system">system</option>
                      <option value="developer">developer</option>
                    </select>
                    <label className="vn-prompt-prio">
                      <span>优先级</span>
                      <input
                        type="number"
                        className="vn-models-input"
                        value={d.priority ?? 0}
                        onChange={e => updateDirective(idx, { priority: Number(e.target.value) || 0 })}
                      />
                    </label>
                    <button
                      type="button"
                      className="vn-models-mini-btn is-danger"
                      onClick={() => removeDirective(idx)}
                    >
                      删除
                    </button>
                  </div>

                  <textarea
                    className="vn-prompt-textarea"
                    rows={3}
                    value={d.content}
                    placeholder="编写指令正文，可插入 {{char}}、{{location}}、{{task}} 宏变量…"
                    onChange={e => updateDirective(idx, { content: e.target.value })}
                  />

                  <div className="vn-prompt-macro-bar">
                    <span>点击插入变量：</span>
                    {MACROS.map(m => (
                      <button
                        key={m}
                        type="button"
                        className="vn-prompt-macro-btn"
                        onClick={() => updateDirective(idx, { content: d.content + m })}
                      >
                        {m}
                      </button>
                    ))}
                    <span className="vn-prompt-char-count">{d.content.length} / 8000</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Read-only System Contract Boundary Notice */}
          <div className="vn-prompt-system-lock">
            <strong>系统维护契约（自动附于上方自定义条目之后，不可被覆盖）</strong>
            <span>XML / JSON 输出契约 · 游戏行动与状态变更权限 · 角色知识与防剧透访问边界</span>
          </div>
        </div>
      )}
    </div>
  );
}
