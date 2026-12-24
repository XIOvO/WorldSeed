import { ProviderPicker } from "./ProviderPicker.tsx";
import { ModelPicker } from "./ModelPicker.tsx";
import type { SettingsProps } from "./SettingsProps.ts";
export function EmbeddingSettings({ view, draft, setDraft, testing, handleSave, handleTest, keyDraft, setKeyDraft }: SettingsProps) {
  function changeUrl(baseUrl: string) {
    if (baseUrl !== draft.embedding.baseUrl) setKeyDraft("");
    setDraft({ ...draft, embedding: { ...draft.embedding, baseUrl } });
  }
  return (
    <div className="vn-models-card">
      <div className="vn-section-head">
        <span>Embedding 向量召回与关系图扩展</span>
      </div>
      <div className="vn-setting-row">
        <div>
          <div className="vn-setting-title">启用向量语义召回</div>
          <div className="vn-setting-sub">关闭时使用纯词法召回，无需外网 Embedding API</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.embedding.enabled}
          className={`vn-switch ${draft.embedding.enabled ? "is-on" : ""}`}
          onClick={() => setDraft({ ...draft, embedding: { ...draft.embedding, enabled: !draft.embedding.enabled } })}
        />
      </div>

      <ProviderPicker embedding url={draft.embedding.baseUrl} onPick={changeUrl} />
      <div className="vn-models-grid-2">
        <label className="vn-models-field">
          <span>Base URL（不含 /embeddings）</span>
          <input
            className="vn-models-input"
            value={draft.embedding.baseUrl}
            placeholder="https://api.openai.com/v1"
            onChange={e => changeUrl(e.target.value)}
          />
        </label>
        <label className="vn-models-field">
          <span>模型名称</span>
          <input
            className="vn-models-input"
            value={draft.embedding.model}
            placeholder="text-embedding-3-small"
            onChange={e => setDraft({ ...draft, embedding: { ...draft.embedding, model: e.target.value } })}
          />
        </label>
        <ModelPicker kind="embedding" provider="embedding" baseUrl={draft.embedding.baseUrl}
          savedUrl={view.config?.embedding?.baseUrl} saved={view.keys.embedding.hasKey} secret={keyDraft}
          value={draft.embedding.model} onSelect={model=>setDraft({...draft,embedding:{...draft.embedding,model}})} />
        <label className="vn-models-field">
          <span>
            API Key {view.keys.embedding.hasKey ? `（已配置 ${view.keys.embedding.hint}）` : "（未配置）"}
          </span>
          <div className="vn-models-key-row">
            <input
              type="password"
              className="vn-models-input"
              value={keyDraft}
              placeholder={view.keys.embedding.hasKey ? "已保存，输入新值可覆盖" : "sk-..."}
              onChange={e => setKeyDraft(e.target.value)}
            />
            {view.keys.embedding.hasKey && (
              <button type="button" className="vn-models-mini-btn" onClick={() => void handleSave({ embedding: null })}>
                清除
              </button>
            )}
          </div>
        </label>
        <label className="vn-models-field">
          <span>向量维度（Dimensions）</span>
          <input
            type="number"
            className="vn-models-input"
            min={16}
            max={16384}
            value={draft.embedding.dimensions}
            onChange={e =>
              setDraft({ ...draft, embedding: { ...draft.embedding, dimensions: Number(e.target.value) || 1536 } })
            }
          />
        </label>
        <label className="vn-models-field">
          <span>向量检索后端</span>
          <select
            className="vn-select"
            value={draft.embedding.vectorBackend}
            onChange={e =>
              setDraft({
                ...draft,
                embedding: { ...draft.embedding, vectorBackend: e.target.value as "exact" | "auto" | "usearch" },
              })
            }
          >
            <option value="exact">Exact（精确全扫）</option>
            <option value="auto">Auto（≥512 条自动启用 USearch）</option>
            <option value="usearch">USearch（原生 ANN 加速）</option>
          </select>
        </label>
        <label className="vn-models-field">
          <span>请求超时（ms）</span>
          <input
            type="number"
            className="vn-models-input"
            min={500}
            max={60000}
            value={draft.embedding.timeoutMs}
            onChange={e =>
              setDraft({ ...draft, embedding: { ...draft.embedding, timeoutMs: Number(e.target.value) || 15000 } })
            }
          />
        </label>
      </div>

      <div className="vn-setting-row">
        <div>
          <div className="vn-setting-title">请求时携带 dimensions 参数</div>
          <div className="vn-setting-sub">仅对支持动态降维的模型开启（如 text-embedding-3-*）</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.embedding.requestDimensions}
          className={`vn-switch ${draft.embedding.requestDimensions ? "is-on" : ""}`}
          onClick={() =>
            setDraft({
              ...draft,
              embedding: { ...draft.embedding, requestDimensions: !draft.embedding.requestDimensions },
            })
          }
        />
      </div>

      <div className="vn-setting-row">
        <div>
          <div className="vn-setting-title">启用 Graphology 关系图扩展（R9）</div>
          <div className="vn-setting-sub">通过共享证据或相同线索补全关联 L1 记忆，无额外向量请求</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.embedding.graphRecall}
          className={`vn-switch ${draft.embedding.graphRecall ? "is-on" : ""}`}
          onClick={() =>
            setDraft({ ...draft, embedding: { ...draft.embedding, graphRecall: !draft.embedding.graphRecall } })
          }
        />
      </div>

      <div className="vn-models-footer">
        <button
          type="button"
          className="vn-models-mini-btn"
          disabled={Boolean(testing)}
          onClick={() => void handleTest("embedding")}
        >
          {testing === "embedding" ? "测试中…" : "测试 Embedding 与维度"}
        </button>
      </div>
    </div>
  );
}
