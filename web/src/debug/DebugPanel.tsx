import { Journal } from "./Journal.tsx";
import { useEffect, useState } from "react";
import "./panel.css";

type Row = {id?:string; text?:string; sourceType?:string; day?:number; summary?:string; entries?:unknown[]};
const layers = {cif:"CIF 档案", state:"当前状态", l0:"L0 证据", l1:"L1 每日记忆", l2:"L2 认知", l3:"L3 身份"};
type Layer = keyof typeof layers;
type Call = {
  id:number; actor?:string; task:string; mode:"rule"|"offline"|"remote"; at:string;
  provider?:string; model?:string; ms:number; system?:string; input:string; output?:string; error?:string;
  parts?:{type:"action"|"dialogue"|"message";text:string}[];
  usage?:{input:number;output:number;cacheRead:number;cacheWrite:number};
  messages?:{role:string;content:string;tokens:number}[];
  estimate?:{amount:number;currency:string};
  recall:{fragment:{content?:string; memoryId?:string; day?:number; evidenceIds?:string[]}}[];
};
type Snapshot = {
  wsp?:{id:string;version:string;preset:string;threads:number;unread:number;
    flags:{id:string;value:boolean}[];hooks:{id:string;phase:string;result?:string}[]};
  save:number|null; openingRequired:boolean; clock?:{day:number;date:string;time:string};location:string;present:string[];
  actor:string; actors:string[]; total:number; events:{sequence:number;type:string;payload:string}[];
  issues:string[]; calls:Call[]; profile:Record<Layer,Row[]|null>|null;
};
const tabs = ["世界事件","决策与模型","角色与记忆","召回追踪"];
const modes = {rule:"本地规则",offline:"离线模型",remote:"远程模型"};
const pretty = (v:unknown) => JSON.stringify(v,null,2);
function json(s:string) { try { return JSON.parse(s); } catch { return null; } }
function hint(s:string) {
  const v = json(s) ?? json(s.trim().split("\n").at(-1)!);
  const text = v?.observation?.playerText || v?.player || v?.text || v?.reply || v?.args?.text || v?.location;
  return typeof text === "string" ? text.slice(0,120) : "";
}
function Block({name,value,open=false}:{name:string;value:unknown;open?:boolean}) {
  return <details open={open}><summary>{name}</summary>
    <pre>{typeof value === "string" ? value : pretty(value)}</pre></details>;
}
function CallView({call:c, show, track}:{call:Call;show:(id:string)=>void;track:boolean}) {
  const rule = c.mode === "rule";
  return <article>
    <div className="line"><h2>#{c.id} · {c.actor || c.task}</h2><span className="tag">{c.model==="offline-rules"?"本地规则":modes[c.mode]}</span></div>
    <p>{c.provider && c.provider+" / "+c.model+" · "}{c.task} · {c.ms} ms · {new Date(c.at).toLocaleTimeString()}</p>
    {c.error && <p className="bad">{c.error}</p>}
    {rule ? <p>规则直接处理观察与可选动作，本次没有模型提示词或 Token 费用。</p> :
      <p>{c.usage ? "Token　输入 "+c.usage.input+" / 输出 "+c.usage.output+"　缓存读 "+c.usage.cacheRead+" / 写 "+c.usage.cacheWrite : "Token 与缓存未上报"}
        {"　"}{c.estimate ? "估算 "+c.estimate.amount+" "+c.estimate.currency : "未计价"}</p>}
    {c.messages?.length ? <section className="fragment">
      <strong>发送顺序 · {c.messages.length} 条消息</strong>
      <p>正文约 {c.messages.reduce((n,m)=>n+m.tokens,0)} Token · 按字符估算，不含协议开销</p>
      {c.usage && (c.usage.input+c.usage.cacheRead+c.usage.cacheWrite)>0 &&
        <p>缓存读取占输入 {Math.round(100*c.usage.cacheRead/(c.usage.input+c.usage.cacheRead+c.usage.cacheWrite))}%</p>}
      {c.messages.map((m,i)=><Block key={i} name={(i+1)+" · "+m.role+"　约 "+m.tokens+" Token"} value={m.content}/>)}
    </section>:null}
    {c.parts?.length ? <section className="fragment"><strong>分段预览 · 候选</strong>
      {c.parts.map((part,i)=><div key={i}>{({action:"动作",dialogue:"台词",message:"消息"})[part.type]}　{part.text}</div>)}
    </section> : null}
    {c.output && <Block name={rule?"规则返回":"模型返回文本"} value={json(c.output) ?? c.output} open={!track && !c.parts}/>}
    {!rule && <><h3>提示词内的召回片段 · {c.recall.length}</h3>
      {c.recall.map((r,i) => <section className="fragment" key={i}>
        <strong>第 {r.fragment.day ?? "?"} 天 · {r.fragment.memoryId}</strong>
        <div>{r.fragment.content}</div>
        <p>L0 证据　{r.fragment.evidenceIds?.length ? r.fragment.evidenceIds.map(id=>
          <button key={id} onClick={()=>show(id)}>#{id} ↗</button>) : "未提供"}</p>
        <Block name="来源与原文" value={r}/>
      </section>)}
      {c.system && <Block name="系统提示词" value={c.system}/>}</>}
    <Block name={rule?"观察与可选动作":c.messages?"编排前输入":"模型输入"} value={c.input} open={rule}/>
  </article>;
}

const fragment = location.hash.slice(1);
if (fragment) {
  history.replaceState(null,"",location.pathname);
  sessionStorage.setItem("ws-inspector",fragment);
}
const token = sessionStorage.getItem("ws-inspector");

export function DebugPanel({ embedded = false }: { embedded?: boolean } = {}) {
  const [data,setData] = useState<Snapshot>();
  const [hasJournal,setHasJournal] = useState(false);
  const [demoAvailable,setDemoAvailable] = useState(false);
  const [source,setSource] = useState("live");
  const [actor,setActor] = useState("");
  const [tab,setTab] = useState(0);
  const [layer,setLayer] = useState<Layer>("l0");
  const [active,setActive] = useState<number>();
  const [query,setQuery] = useState("");
  const [tick,setTick] = useState(0);
  const [auto,setAuto] = useState(true);
  const [error,setError] = useState("");
  const [updated,setUpdated] = useState("");
  useEffect(() => {
    const cancel = new AbortController();
    let timer:number;
    async function refresh() {
      try {
        if (!embedded && !token) throw Error("请从启动终端打开本次运行的完整调试链接。");
        const headers: Record<string, string> = !embedded && token ? { Authorization: "Bearer " + token } : {};
        const response = await fetch("/api/debug?"+new URLSearchParams({source,actor}),{
          headers,signal:cancel.signal,cache:"no-store"});
        if (response.status === 409) throw Error("游戏正在结算，稍后重试");
        if (!response.ok) throw Error(response.status===401 ? "授权已过期，请重新打开终端中的链接。" : "无法读取调试数据");
        const {snapshot,demoAvailable,journalAvailable} = await response.json();
        if (cancel.signal.aborted) return;
        setHasJournal(Boolean(journalAvailable)); setData(snapshot); setDemoAvailable(demoAvailable); setError("");
        setUpdated(new Date().toLocaleTimeString());
      } catch(e) {
        if (!cancel.signal.aborted) setError(e instanceof Error ? e.message : "连接中断");
      } finally {
        if (auto && (embedded || token) && source==="live" && !cancel.signal.aborted)
          timer = window.setTimeout(refresh,3000);
      }
    }
    void refresh();
    return () => {cancel.abort(); clearTimeout(timer);};
  },[embedded,source,actor,tick,auto]);
  function navigate(next:number) { setTab(next); setQuery(""); setActive(undefined); }
  const match = (v:unknown) => !query || pretty(v).toLowerCase().includes(query.trim().toLowerCase());
  const events = data?.events.filter(match) ?? [];
  const calls = data?.calls.filter(c => (tab!==3 || c.recall.length) && match(c)) ?? [];
  const current = calls.find(c => c.id === active) ?? calls[0];
  const event = events.find(e => e.sequence === active) ?? events[0];
  const entries = data?.profile?.[layer];
  const visible = entries?.filter(r=>layer==="l0" && query.startsWith("#") ? r.id===query.slice(1) : match(r));
  const rule = data?.calls.find(c=>c.mode==="rule" && c.actor===data.actor && json(c.input)?.observation?.self?.profile);
  const bio = rule && json(rule.input)?.observation?.self?.profile;
  const demo = source==="demo";
  return <div className={embedded ? "ws-debug is-embedded" : "ws-debug is-standalone"}><main>
    <header>
      {!embedded ? (
        <div className="brand"><b>W</b><div>WorldSeed<small>开发者面板　/　只读</small></div></div>
      ) : (
        <div className="ws-debug-subhead">实时只读观测 · 不写入世界状态</div>
      )}
      <div className="tools">
        {demoAvailable && <select aria-label="数据来源" value={source} onChange={e=>{
          setData(undefined);setSource(e.target.value);setActor("");navigate(0);
        }}><option value="live">当前游戏</option><option value="demo">离线示例 · 三天</option></select>}
        {!demo && <label><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>自动刷新</label>}
        <button onClick={()=>setTick(x=>x+1)}>刷新</button>
      </div>
    </header>
    {hasJournal && !demo && <Journal token={embedded ? null : token} />}
    {error && <p role="alert" className="bad">{error} {data && "· 当前显示上次快照"}</p>}
    {data && <>
      <div className="line status"><span>{data.wsp ? "世界包 · "+data.wsp.id+" "+data.wsp.version+" / "+data.wsp.preset+" · 离线固定回复" : demo ? "校园示例 · 模拟回复 · 独立快照" : "当前存档 #"+data.save}</span>
        <small>{updated} 更新</small></div>
      <div className="stats">
        <div><small>世界时间　{data.clock?.date}</small><b>第 {data.clock?.day ?? "—"} 天　{data.clock?.time}</b></div>
        <div><small>所在地点</small><b>{data.location || "待开局"}</b></div>
        <div><small>可对话角色</small><b>{data.openingRequired ? "待开局" : data.present.join("、") || "暂无"}</b></div>
        <div><small>累计事件 / 近期决策与请求</small><b>{data.total}　/　{data.calls.length}</b></div>
      </div>
      {data.wsp && <details open><summary>剧情与 Flag　·　手机 {data.wsp.threads} 个会话，{data.wsp.unread} 条未读</summary>
        <div className="line">{data.wsp.hooks.map(h=><span className="tag" key={h.id}>{h.id} · {h.phase}{h.result?" → "+h.result:""}</span>)}</div>
        <div className="line">{data.wsp.flags.map(f=><span key={f.id}>{f.id}　{f.value?"已开启":"未开启"}</span>)}</div>
      </details>}
      <nav>{tabs.map((t,i)=><button key={t} aria-pressed={tab===i} onClick={()=>navigate(i)}>{t}</button>)}</nav>
      <div className="line search">
        <small>{["History · 最近 100 条已提交事件","当前会话最近 100 次调用 · 返回值不代表已提交",
          "L0 最近 100 条 · L1 最近 30 天 · 其余为当前可读投影","仅列出含召回片段的角色请求 · 不推测候选分数"][tab]}</small>
        <input type="search" placeholder="搜索编号、角色或内容" aria-label="搜索" value={query} onChange={e=>setQuery(e.target.value)}/>
      </div>
      {tab===2 ? <div className="grid">
        <aside><select aria-label="角色" value={data.actor} onChange={e=>{setActor(e.target.value);setQuery("");}}>
          {data.actors.map(a=><option key={a}>{a}</option>)}</select>
          {(Object.keys(layers) as Layer[]).map(l=><button key={l} aria-pressed={l===layer} onClick={()=>{setLayer(l);setQuery("");}}>
            {layers[l]}<span>{data.profile?.[l]?.length ?? "—"}</span></button>)}
        </aside>
        <article key={data.actor+layer+data.save}><h2>{data.actor} · {layers[layer]}</h2>
          {typeof bio==="string" && <p>最近一次规则观察中的角色设定　{bio}</p>}
          {data.issues.length>0 && <p className="bad">读取受限　{data.issues.join("、")}</p>}
          {layer==="l3" && <p>来自 CIF 的稳定身份片段。</p>}
          {!entries ? <p>当前世界未挂载此服务，或该角色没有可读投影。</p> :
          !visible?.length ? <p>当前窗口内暂无匹配条目。</p> :
          visible.map((r,i)=><Block key={r.id ?? r.day ?? i} open={i===0} name={
            layer==="l1" ? "第 "+r.day+" 天 · "+(r.entries?.length ?? 0)+" 条 · "+(r.summary || "无摘要") :
            (r.id ? "#"+r.id+"　":"")+(r.sourceType || r.text || "记录")} value={r}/>)}
        </article>
      </div> : <div className="grid">
        <aside>{tab===0 ? events.map(e=><button key={e.sequence} aria-pressed={e===event} onClick={()=>setActive(e.sequence)}>
          <span>#{e.sequence}</span>{e.type}<small>{hint(e.payload)}</small></button>) :
          calls.map(c=><button key={c.id} aria-pressed={c===current} onClick={()=>setActive(c.id)}>
            <span>#{c.id}</span>{c.actor || c.task} · {modes[c.mode]} {c.error && " · 异常"}
            <small>{hint(c.input) || c.task}</small></button>)}
        </aside>
        {tab===0 && event ? <article key={event.sequence}><small>已提交 · #{event.sequence}</small>
          <h2>{event.type}</h2><Block name="事件内容" value={event.payload} open/></article> :
        tab!==0 && current ? <CallView key={source+"-"+data.save+"-"+current.id+"-"+tab} call={current} track={tab===3}
          show={id=>{setActor(current.actor || "");setLayer("l0");navigate(2);setQuery("#"+id);}}/> :
        <article><h2>{query ? "没有匹配项" : tab===3 ? "尚未检测到召回注入" : "暂无记录"}</h2>
          <p>{query ? "试试其他关键词。" : tab===3 ? "本地规则没有模型提示词。可在离线示例中检查跨日召回。" : "在游戏中完成开局并发起对话后，回到这里查看。"}</p></article>}
      </div>}
    </>}
  </main></div>;
}
