import {useEffect,useState} from "react";
import {api} from "../../api.ts";
import type {RuntimeInfo} from "../../types.ts";
import type { SettingsProps } from "./SettingsProps.ts";
export function DecisionSettings({ view, draft, setDraft, testing, handleSave, handleTest, keyDraft, setKeyDraft }: SettingsProps) {
  const [status,setStatus]=useState<RuntimeInfo["decisions"]>();
  useEffect(()=>{
    let active=true;
    api.getRuntimeInfo().then(info=>{if(active)setStatus(info.decisions)}).catch(()=>{if(active)setStatus(undefined)});
    return ()=>{active=false};
  },[view]);
  return (
    <div className="vn-models-card">
      <div className="vn-section-head">
        <span>结构化决策模型（Jev / Typed Decision）</span>
      </div>
      <div className="vn-setting-sub" role="status">
        {status?<>实际运行 · 意图 {status.intent?"开":"关"} · 剧情筛选 {status.plot?"开":"关"} · 重排 {status.recall?"开":"关"}
        {status.warning&&<p>{status.warning}</p>}
        {status.usage&&<p>已请求 {status.usage.total.dispatched}/{status.usage.maxCalls} 次，成功 {status.usage.total.succeeded} 次，可用预算 ${(status.usage.remainingNanoUsd/1e9).toFixed(4)} {status.usage.blocked??""}</p>}</>:"运行状态暂不可用"}
      </div>
      <div className="vn-setting-row">
        <div>
          <div className="vn-setting-title">启用决策模型</div>
          <div className="vn-setting-sub">关闭时自动使用本地离线规则解释器</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.decision.enabled}
          className={`vn-switch ${draft.decision.enabled ? "is-on" : ""}`}
          onClick={() => setDraft({ ...draft, decision: { ...draft.decision, enabled: !draft.decision.enabled } })}
        />
      </div>

      <div className="vn-models-grid-2">
        <label className="vn-models-field">
          <span>供应商端点</span>
          <select
            className="vn-select"
            value={draft.decision.supplier}
            onChange={e =>
              setDraft({
                ...draft,
                decision: { ...draft.decision, supplier: e.target.value as "typesafe" | "jevmodel" },
              })
            }
          >
            <option value="typesafe">TypeSafe（api.typesafe.ai）</option>
            <option value="jevmodel">JevModel（jevmodel.org）</option>
          </select>
        </label>
        <label className="vn-models-field">
          <span>模型版本</span>
          <input
            className="vn-models-input"
            value={draft.decision.model}
            placeholder="jev-1.16.0"
            onChange={e => setDraft({ ...draft, decision: { ...draft.decision, model: e.target.value } })}
          />
        </label>
        <label className="vn-models-field">
          <span>
            API Key {view.keys.decision.hasKey ? `（已配置 ${view.keys.decision.hint}）` : "（未配置）"}
          </span>
          <div className="vn-models-key-row">
            <input
              type="password"
              className="vn-models-input"
              value={keyDraft}
              placeholder={view.keys.decision.hasKey ? "已保存，输入新值可覆盖" : "输入 Jev API Key"}
              onChange={e => setKeyDraft(e.target.value)}
            />
            {view.keys.decision.hasKey && (
              <button type="button" className="vn-models-mini-btn" onClick={() => void handleSave({ decision: null })}>
                清除
              </button>
            )}
          </div>
        </label>
        <label className="vn-models-field">
          <span>请求超时（ms）</span>
          <input
            type="number"
            className="vn-models-input"
            min={500}
            max={50000}
            value={draft.decision.timeoutMs}
            onChange={e =>
              setDraft({ ...draft, decision: { ...draft.decision, timeoutMs: Number(e.target.value) || 10000 } })
            }
          />
        </label>
        <label className="vn-models-field">
          <span>单会话最大调用次数</span>
          <input
            type="number"
            className="vn-models-input"
            min={1}
            value={draft.decision.maxCalls}
            onChange={e =>
              setDraft({ ...draft, decision: { ...draft.decision, maxCalls: Number(e.target.value) || 64 } })
            }
          />
        </label>
        <label className="vn-models-field">
          <span>单会话费用上限（USD）</span>
          <input
            type="number"
            step="0.05"
            min={0}
            className="vn-models-input"
            value={draft.decision.budgetUsd}
            onChange={e =>
              setDraft({ ...draft, decision: { ...draft.decision, budgetUsd: Number(e.target.value) || 0 } })
            }
          />
        </label>
      </div>

      <div className="vn-setting-row">
        <div>
          <div className="vn-setting-title">用于玩家自然语言意图解释</div>
          <div className="vn-setting-sub">模型模式下识别行动与受话人。未确认的动作不会作为台词发出。</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.decision.useForIntent}
          className={`vn-switch ${draft.decision.useForIntent ? "is-on" : ""}`}
          onClick={() =>
            setDraft({ ...draft, decision: { ...draft.decision, useForIntent: !draft.decision.useForIntent } })
          }
        />
      </div>

      <div className="vn-setting-row">
        <div>
          <div className="vn-setting-title">GM 剧情相关性预筛</div>
          <div className="vn-setting-sub">仅在进行中的委托有新对话时检查。发送剧情标题和本轮对话，高度无关时跳过裁判。不会阻止定时事件。</div>
        </div>
        <button type="button" role="switch" aria-label="GM 剧情相关性预筛"
          aria-checked={!!draft.decision.useForPlot}
          className={`vn-switch ${draft.decision.useForPlot?"is-on":""}`}
          onClick={()=>setDraft({...draft,decision:{...draft.decision,useForPlot:!draft.decision.useForPlot}})}/>
      </div>
      <div className="vn-setting-row">
        <div>
          <div className="vn-setting-title">重排角色记忆与原作资料</div>
          <div className="vn-setting-sub">会向 JEV 发送当前查询和候选片段，包括角色本人参与的旧对话。失败保留原序。仅支持 TypeSafe jev-1.16.0。</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={draft.decision.useForRerank}
          className={`vn-switch ${draft.decision.useForRerank ? "is-on" : ""}`}
          onClick={() =>
            setDraft({ ...draft, decision: { ...draft.decision, useForRerank: !draft.decision.useForRerank } })
          }
        />
      </div>

      <div className="vn-models-footer">
        <button
          type="button"
          className="vn-models-mini-btn"
          disabled={Boolean(testing)}
          onClick={() => void handleTest("decision")}
        >
          {testing === "decision" ? "测试中…" : "测试决策模型连接"}
        </button>
      </div>
    </div>
  );
}
