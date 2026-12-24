import { useEffect, useRef, useState } from "react";

export function ReplyTargets({ actors, text, onCancel, onSend }: {
  actors: string[];
  text: string;
  onCancel: () => void;
  onSend: (ids: string[]) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="reply-title" onCancel={onCancel}
    style={{width:"min(440px, 86vw)", margin:"auto",padding:24,border:0,borderRadius:18,
      color:"#25394c",background:"#f7fbff",boxShadow:"0 12px 80px #102b4966"}}>
    <h3 id="reply-title">希望谁回应？</h3>
    <p style={{maxHeight:"20vh",overflow:"auto",overflowWrap:"anywhere"}}>{text}</p>
    <small>只让选中的角色回应。其他在场者仍可能听见，最多选 8 人。</small>
    <div style={{display:"flex",flexWrap:"wrap",gap:10,margin:"18px 0",maxHeight:"34vh",overflow:"auto"}}>
      {actors.map(actor => {
        const active = ids.includes(actor);
        return <button key={actor} type="button" aria-pressed={active}
          disabled={!active && ids.length >= 8}
          style={{border:"1px solid #9db7cd",borderRadius:16,padding:"7px 13px",
            background:active?"#416b93":"white",color:active?"white":"#294660"}}
          onClick={()=>setIds(active?ids.filter(id=>id!==actor):[...ids,actor])}>
          {active?"✓ ":""}{actor}</button>;
      })}
    </div>
    <div style={{display:"flex",justifyContent:"space-between"}}>
      <button type="button" onClick={onCancel}>返回修改</button>
      <button type="button" disabled={!ids.length} onClick={()=>onSend(ids)}
        style={{background:ids.length?"#416b93":"#889bac",color:"white",borderRadius:12,padding:"9px 18px"}}>
        发送（{ids.length}）</button>
    </div>
  </dialog>;
}
