import { useEffect, useRef, useState, type ComponentProps } from "react";
import { api, type StartReview } from "../api.ts";
import {ExtraSettingsReview} from "./ExtraSettingsReview.tsx";
import { LifeReview } from "./LifeReview.tsx";
import { OpeningModal } from "./OpeningModal.tsx";

type Props = Omit<ComponentProps<typeof OpeningModal>, "onSubmit" | "onOffline" | "onReuse"> & {
  onConfirm: (review: StartReview) => void;
  reuse?: () => void;
};

function OpeningProgress({cancel}:{cancel:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [elapsed,setElapsed] = useState(0);
  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    const began=performance.now();
    const timer=window.setInterval(()=>setElapsed(Math.floor((performance.now()-began)/1000)),1000);
    return ()=>{window.clearInterval(timer);el.close()};
  },[]);
  return <dialog ref={dialog} aria-labelledby="opening-progress-title"
    onCancel={e=>{e.preventDefault();cancel()}}
    style={{margin:"auto",padding:24,border:"1px solid #cbdce9",borderRadius:18,
      background:"#f7fbff",color:"#25394c",boxShadow:"0 12px 60px #102b4944",width:"min(390px,86vw)"}}>
    <strong id="opening-progress-title">正在生成开局档案</strong>
    <p style={{fontVariantNumeric:"tabular-nums",marginBlock:14}}>已用 {Math.floor(elapsed/60)} 分 {String(elapsed%60).padStart(2,"0")} 秒</p>
    <p style={{lineHeight:1.65,marginBottom:16}}>整理人物经历和额外设定时，GM 可能还需检索原作资料。取消后会保留你的输入。</p>
    <button type="button" className="vn-models-mini-btn" onClick={cancel}>取消生成</button>
  </dialog>;
}

export function OpeningReview({ onConfirm, reuse, ...form }: Props) {
  const [draft, setDraft] = useState<StartReview | null>(null);
  const [previous,setPrevious]=useState<string|null>(null);
  const [generating, setGenerating] = useState(false);
  const [failure, setFailure] = useState("");
  const request = useRef<AbortController|null>(null);
  useEffect(()=>()=>{request.current?.abort();request.current=null},[]);
  const progress=generating && <OpeningProgress cancel={()=>request.current?.abort()}/>;
  const busy = generating || form.busy;
  async function generate(mode: "model" | "offline") {
    if (busy || request.current) return;
    const controller=new AbortController();
    request.current=controller;
    setFailure("");
    setGenerating(true);
    try {
      const result=await api.reviewOpening(form.answers, mode, controller.signal);
      if(controller.signal.aborted)return;
      setPrevious(null);
      setDraft(result.opportunity?{...result,participate:false}:result);
    } catch (e) {
      if(!controller.signal.aborted)setFailure(e instanceof Error ? e.message : "未能生成档案，请重试。");
    } finally {
      if(request.current===controller){
        request.current=null;
        setGenerating(false);
      }
    }
  }
  if (!draft)
    return (
      <>{progress}<div inert={generating}>
        <OpeningModal
          {...form}
          busy={busy}
          error={failure || form.error}
          onReuse={reuse}
          onOffline={() => void generate("offline")}
          onSubmit={(e) => {
            e.preventDefault();
            void generate("model");
          }}
        />
      </div></>
    );
  const invalidSettings=draft.settings?.some(row=>!row.text.trim()) || JSON.stringify(draft.settings??[]).length>6000;
  const original=form.form.fields.filter(f=>f.id!=="start-date" && f.id!=="extra-settings" && form.answers[f.id]?.trim())
    .map(f=>f.label+"："+form.answers[f.id]).join("\n");
  return (
    <div className="vn-modal-backdrop">
      {progress}
      <form
        className="vn-open-card vn-paper-tex"
        style={{
          display: "block",
          maxWidth: 760,
          height: "auto",
          maxHeight: "90vh",
          overflowY: "auto",
          padding: "clamp(18px,4vw,40px)",
        }}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !invalidSettings && !draft.warning && draft.profile.trim() && draft.scene.trim()) onConfirm(draft);
        }}
      >
        <div className="vn-open-sheet-head">
          <h2>确认人物档案</h2>
          <p>
            {draft.mode === "model" ? "GM 已根据你的设定整理，可直接修改。" : "离线整理 · 未调用模型。"}{" "}
            确认后才写入本次开局。
          </p>
        </div>
        {(failure || form.error) && (
          <div className="vn-error" role="alert">
            {failure || form.error}
          </div>
        )}
        <label className="vn-field">
          私人档案 · {draft.profile.length} / 6000
          <textarea
            className="vn-field-input"
            style={{ height: "24vh", resize: "vertical" }}
            disabled={busy}
            maxLength={6000}
            value={draft.profile}
            onChange={(e) => setDraft({ ...draft, profile: e.target.value })}
          />
        </label>
        <details>
          <summary>对照玩家原文 · {original.length} 字（单独保存）</summary>
          <div style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{original}</div>
        </details>
        {original && original.length<=6000 && <button className="vn-models-mini-btn" type="button" disabled={busy}
          onClick={()=>{
            setPrevious(previous===null ? draft.profile : null);
            setDraft({...draft,profile:previous??original});
          }}>{previous===null?"用原文重建档案":"恢复替换前的档案"}</button>}
        {draft.settings && <ExtraSettingsReview source={form.answers["extra-settings"]??""} rows={draft.settings}
          cast={draft.cast??[]} conflicts={draft.conflicts??[]} onChange={settings=>setDraft({...draft,settings})}/>}
        {draft.opportunity && <div className="vn-field">
          <label><input type="checkbox" checked={!!draft.participate}
            onChange={e=>setDraft({...draft,participate:e.target.checked})}/> {draft.opportunity.label}</label>
          <small>{draft.opportunity.guidance}</small>
          {draft.reason && <p>GM 建议依据 · {draft.reason}</p>}
        </div>}
        {draft.warning && (
          <div role="alert" className="vn-error">
            {draft.warning}
            <button
              type="button"
              className="vn-models-mini-btn"
              onClick={() => setDraft({ ...draft, warning: undefined })}
            >
              已核对
            </button>
          </div>
        )}
        <LifeReview draft={draft} change={setDraft} disabled={busy} />
        <label className="vn-field">
          开场旁白 · {draft.date} {draft.time} · {draft.location}
          <textarea
            className="vn-field-input"
            style={{ height: "16vh", resize: "vertical" }}
            disabled={busy}
            maxLength={600}
            value={draft.scene}
            onChange={(e) => setDraft({ ...draft, scene: e.target.value })}
          />
        </label>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
          <button
            type="button"
            className="vn-models-mini-btn"
            disabled={busy}
            onClick={() => {
              setFailure("");
              setDraft(null);
            }}
          >
            返回修改原始设定
          </button>
          <button
            type="button"
            className="vn-models-mini-btn"
            disabled={busy}
            onClick={() => void generate("model")}
          >
            {generating ? "正在生成…" : "重新生成"}
          </button>
          <button
            type="submit"
            className="vn-open-submit vn-open-submit-inline"
            disabled={busy || invalidSettings || !!draft.warning || !draft.profile.trim() || !draft.scene.trim()}
          >
            {form.busy ? "正在进入…" : "确认并进入故事"}
          </button>
        </div>
      </form>
    </div>
  );
}
