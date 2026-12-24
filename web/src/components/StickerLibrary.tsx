import {useRef,useState} from "react";
import "./stickers.css";

export type CustomSticker={id:string;label:string;tags:string[];src:string;active:boolean;favorite:boolean;actors:string[]|null};
export type Library={actors:string[];items:CustomSticker[]};
type Result=Library & {imported?:number;duplicates?:number};
export async function requestStickers(action:string,body?:unknown):Promise<Result>{
  const res=await fetch("/api/stickers/"+action,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{});
  const result=await res.json();
  if(!res.ok) throw Error(result.error);
  return result;
}
function load(file:File){
  return new Promise<{name:string;data:string}>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve({name:file.name,data:String(reader.result).split(",")[1]});
    reader.onerror=()=>reject(Error("file_read_failed"));
    reader.readAsDataURL(file);
  });
}
type Props={library:Library;update:(next:Library)=>void;send:(id:string)=>void;busy:boolean};
export function StickerLibrary({library,update,send,busy}:Props){
  const picker=useRef<HTMLInputElement>(null);
  const [query,search]=useState("");
  const [mode,setMode]=useState<"all"|"favorite"|"manage">("all");
  const [pending,setPending]=useState(false);
  const [notice,message]=useState("");
  const [draft,edit]=useState<CustomSticker|null>(null);
  const [terms,setTerms]=useState("");
  const [files,choose]=useState<File[]>([]);
  const [name,rename]=useState("");
  const disabled=busy||pending;
  function reset(){choose([]);edit(null);setTerms("");rename("");}
  function select(input:FileList|null){
    const list=Array.from(input??[]);
    if(!list.length)return;
    message("");
    const zip=list.some(f=>/\.zip$/i.test(f.name));
    if(zip && list.length!==1)return message("一次请选择一个 ZIP，或多张图片。");
    if(list.length>100||list.reduce((s,f)=>s+f.size,0)>16*1024*1024||(!zip&&list.some(f=>f.size>4*1024*1024)))
      return message("每张最多 4 MB，每批最多 100 张、16 MB。");
    reset();choose(list);
    if(list.length===1&&!zip)rename(list[0].name.replace(/\.[^.]+$/,"").slice(0,40));
  }
  async function save(item?:CustomSticker){
    if(disabled)return;
    setPending(true);message("");
    try{
      const result=item?await requestStickers("edit",item):await requestStickers("import",{
        files:await Promise.all(files.map(async f=>({...await load(f),label:name,tags:terms})))
      });
      update(result);
      if(!item){
        search("");setMode("all");
        message("新增 "+result.imported+" 张，跳过重复 "+result.duplicates+" 张");
      }else message("已保存");
      reset();
    }catch{
      message(item?"保存失败，请检查名称与权限。":"导入失败，请检查图片、索引和大小。整批未导入。");
    }finally{setPending(false);}
  }
  const matches=library.items.filter(i=>(mode==="manage"||i.active)&&(mode!=="favorite"||i.favorite)
    &&[i.label,...i.tags].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const single=files.length===1&&!/\.zip$/i.test(files[0].name);
  return <div className="ws-stickers">
    <input hidden ref={picker} type="file" accept=".zip,.jpg,.jpeg,.png,.gif,.webp" multiple
      onChange={e=>{select(e.target.files);e.target.value="";}}/>
    {draft||files.length? <div className="ws-editor">
      <div className="ws-row"><strong>{draft?"编辑贴图":files.length===1?files[0].name:files.length+" 张图片"}</strong>
        <button disabled={disabled} onClick={()=>{reset();message("");}}>返回</button></div>
      {draft&&<img src={draft.src} alt={draft.label}/>}
      {(draft||single)?<>
        <input aria-label="贴图名称" maxLength={40} placeholder="贴图名称" value={draft?draft.label:name}
          onChange={e=>draft?edit({...draft,label:e.target.value}):rename(e.target.value)}/>
        <input aria-label="语义标签" placeholder="标签，如 尴尬、累瘫、自嘲" value={terms} maxLength={360}
          onChange={e=>setTerms(e.target.value)}/>
      </>:<small>批量读取文件名或 ZIP 内的 JSON、CSV 标签，导入后可逐张编辑。</small>}
      {!draft&&<small>默认所有角色可用。选图时只提供名称和标签，不发送图片。</small>}
      {draft&&<>
        <strong>允许哪些角色发送</strong>
        <div className="ws-row">
          <label><input type="checkbox" checked={draft.actors===null} onChange={e=>edit({...draft,actors:e.target.checked?null:[]})}/>全部</label>
          {library.actors.map(a=><label key={a}><input type="checkbox" checked={draft.actors===null||draft.actors.includes(a)}
            onChange={e=>{const list=draft.actors??library.actors;edit({...draft,actors:e.target.checked?[...list,a]:list.filter(x=>x!==a)});}}/>{a}</label>)}
        </div>
        {draft.actors?.length===0&&<small>仅玩家可发送</small>}
        <label><input type="checkbox" checked={draft.active} onChange={e=>edit({...draft,active:e.target.checked})}/>启用贴图（停用后保留历史）</label>
      </>}
      <button className="ws-import" disabled={disabled||((!!draft||single)&&!(draft?.label??name).trim())}
        onClick={()=>void save(draft?{...draft,tags:terms.split(/[,，、;；|]/)}:undefined)}>{pending?"处理中…":draft?"保存":"确认导入"}</button>
    </div>:<>
      <div className="ws-row">{(["all","favorite","manage"] as const).map((key,i)=>
        <button key={key} aria-pressed={mode===key} onClick={()=>{setMode(key);message("");}}>{["已导入","收藏","管理"][i]}</button>)}
        <button className="ws-import" disabled={disabled} onClick={()=>picker.current?.click()}>＋ 导入</button>
      </div>
      <input type="search" placeholder="搜索名称或标签" aria-label="搜索贴图" value={query} onChange={e=>search(e.target.value)}/>
      {!matches.length&&<small>{!library.items.length?"可选择 PNG、GIF、WebP、JPG 或 ZIP。":"这里还没有匹配的贴图。"}</small>}
      <div className="ws-grid">{matches.map(item=><div key={item.id}>
        <button disabled={disabled} title={item.tags.join("、")} onClick={()=>{
          if(mode==="manage"){edit(item);setTerms(item.tags.join("、"));message("");}
          else send(item.id);
        }}><img loading="lazy" alt={item.label} src={item.src}/><span>{!item.active?"已停用 · ":""}{item.label}</span></button>
        <button className="ws-star" disabled={disabled} aria-label={"收藏 "+item.label} aria-pressed={item.favorite}
          onClick={()=>void save({...item,favorite:!item.favorite})}>{item.favorite?"★":"☆"}</button>
      </div>)}</div>
    </>}
    {notice&&<small role="status">{notice}</small>}
    {!draft&&!files.length&&mode==="manage"&&<small>点击贴图编辑名称、标签和发送权限。</small>}
  </div>;
}
