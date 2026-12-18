import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { OPENING_V1, type OpeningV1 } from "../../sdk/services/opening.ts";
import { EVIDENCE_V2, type EventEvidenceV2, type EventTime } from "../../sdk/services/evidence-events.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";

export const PAST_VIEW="world.backstory.v1";
export const PAST_CONTEXT="world.context-source.backstory.v1";
export const PAST_WRITE="backstory.record";

type Option={id:string; text:string};
export type PastTopic={
  id:string; actor:string; relation:string; period:string; cues:string[];
  tier:"everyday"|"action"|"major"|"private"; options:Option[];
};
type Topic=PastTopic & {field:string};
export type Perspective="experience"|"feeling"|"impression"|"account";
export type PastEntry={
  topic:string; period:string; recordedAt:string; text:string;
  kind:Perspective|"fact"|"private"|"pending"|"declined"; option:string|null;
  owner:"actor"|"player"|"shared"; author:"player"|"actor"|"gm";
};
type Statement={source:number; at:EventTime|null; text:string; status:"player-statement-unverified"};
export type PastView={
  player():PastEntry[];
  brief(topic:string,actor:string|null):{period:string; options:Option[]; memories:PastEntry[]; heard:Statement[]};
};
function invalid():never {throw Error("past_invalid");}
function exact(raw:Json,keys:string[]){
  const row=object(raw);
  if(Object.keys(row).length!==keys.length || keys.some(k=>!Object.hasOwn(row,k))) invalid();
  return row;
}
function text(v:Json,max:number){
  const s=string(v);
  if(s.length>max || /[\u0000-\u001f\u007f]/u.test(s)) invalid();
  return s;
}
function id(v:Json){
  const s=text(v,48);
  if(!/^[a-z][a-z0-9-]*$/.test(s)) invalid();
  return s;
}
function compile(config:Json,opening:OpeningV1){
  const input=object(config).topics, topics=new Map<string,Topic>();
  if(!Array.isArray(input) || !input.length || input.length>64) invalid();
  for(const raw of input){
    const r=object(raw), key=id(r.id), actor=text(r.actor,160), field=id(r.field), relation=id(r.relation);
    const f=opening.form().fields.find(x=>x.id===field);
    const {tier,cues,options}=r;
    if(topics.has(key) || f?.kind!=="choice" || !f.options.some(o=>o.id===relation) ||
        (tier!=="everyday" && tier!=="action" && tier!=="major" && tier!=="private") ||
        !Array.isArray(cues) || !cues.length || cues.length>12 ||
        !Array.isArray(options) || options.length>12 || (tier==="private")!==(options.length===0)) invalid();
    const choices=options.map(v=>({id:id(object(v).id),text:text(object(v).text,300)}));
    if(new Set(choices.map(c=>c.id)).size!==choices.length) invalid();
    topics.set(key,{id:key,actor,field,relation,tier,period:text(r.period,80),cues:cues.map(c=>text(c,40)),options:choices});
  }
  return topics;
}
const perspectives=["experience","feeling","impression","account"];
const entries=(raw:Json)=>raw as PastEntry[];
const append=(state:Json,payload:Json)=>[...entries(state),payload];
const matches=(t:Topic,s:string)=>t.cues.some(c=>s.includes(c));

/** Only the trusted world assigns the topic, scope, options and authority tier. */
export const backstory:PluginModule={
  id:"backstory",version:"1.0.0",
  inject:[DOMAIN_REGISTRY,PREPARED_REGISTRY,OPENING_V1,WORLD_CLOCK_V1,EVIDENCE_V2],
  provides:[PAST_VIEW,PAST_CONTEXT],
  apply(ctx,config){
    const opening=ctx.get(OPENING_V1) as OpeningV1;
    const clock=ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const evidence=ctx.get(EVIDENCE_V2) as EventEvidenceV2;
    const topics=compile(config,opening);
    const domain=domainRegistry(ctx).register({
      namespace:"backstory",initial:[],commands:{},reducers:{
        "backstory.remembered":append,"backstory.established":append,
        "backstory.proposed":append,"backstory.declined":append,
      },
    });
    ctx.effect(()=>domain.dispose);
    function eligible(key:string){
      const t=topics.get(key);
      if(!t || opening.current()?.answers[t.field]!==t.relation) throw Error("past_unavailable");
      return t;
    }
    function current(state:Json){
      const rows=entries(state);
      const settled=new Set<string>(),declined=new Set<string>();
      for(const row of rows){
        if(row.kind==="fact") settled.add(row.topic);
        if(row.kind==="declined") declined.add(row.topic+":"+row.option);
      }
      return rows.filter(r=>r.kind!=="pending" || (!settled.has(r.topic) && !declined.has(r.topic+":"+r.option)));
    }
    const registry=ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
    const unregister=registry.register(PAST_WRITE,(state,request,candidate)=>{
      const {topic,author,actor}=exact(request,["topic","author","actor"]);
      const t=eligible(id(topic));
      if(author!=="player" && author!=="actor" && author!=="gm") invalid();
      if(author==="actor"?actor!==t.actor:actor!==null) throw Error("past_forbidden");
      const rows=current(state).filter(r=>r.topic===topic);
      const {date,time}=clock.view();
      const base={topic:t.id,period:t.period,recordedAt:date+"T"+time,author};
      const kind=string(object(candidate).kind);
      if(t.tier==="private" && (author!=="player" || kind!=="private")) throw Error("past_forbidden");
      if(kind==="private" || perspectives.includes(kind)){
        if(author==="player" ? kind!=="account" && kind!=="private" : kind==="private") throw Error("past_forbidden");
        const owner=author==="player"?"player":"actor";
        const value=text(exact(candidate,["kind","text"]).text,300);
        if(rows.some(r=>r.owner===owner && r.kind===kind && r.text===value)) throw Error("past_duplicate");
        if(rows.filter(r=>r.owner===owner).length>=16) throw Error("past_limit");
        return [{type:"backstory.remembered",payload:{...base,owner,kind,option:null,text:value}}];
      }
      if(author==="actor" || !["pick","accept","decline"].includes(kind) ||
        (kind!=="pick" && author!=="player")) throw Error("past_forbidden");
      const choice=id(exact(candidate,["kind","option"]).option);
      const option=t.options.find(o=>o.id===choice);
      if(!option) invalid();
      if(rows.some(r=>r.kind==="fact")) throw Error("past_already_set");
      const pending=rows.find(r=>r.kind==="pending");
      if(kind!=="pick" && pending?.option!==choice) throw Error("past_not_pending");
      if(kind==="pick" && pending) throw Error("past_pending");
      if(author==="gm" && rows.some(r=>r.kind==="declined" && r.option===choice)) throw Error("past_declined");
      const value={...base,option:choice,text:option.text};
      if(kind==="decline") return [{type:"backstory.declined",payload:{...value,owner:"player",kind:"declined"}}];
      if(author==="gm" && t.tier!=="everyday")
        return [{type:"backstory.proposed",payload:{...value,owner:"player",kind:"pending"}}];
      return [{type:"backstory.established",payload:{...value,owner:"shared",kind:"fact"}}];
    });
    ctx.effect(()=>unregister);

    const actorRows=(actor:string)=>current(domain.read()).filter(r=>r.owner!=="player" && topics.get(r.topic)?.actor===actor);
    // Only committed, witnessed speech can supply a new report. Never look up a player's secret text.
    function statements(actorId:string, relevant:Topic[]):Statement[]{
      const rows=evidence.read(actorId), heard:Statement[]=[];
      for(let i=rows.length-1;i>=0 && heard.length<3;i--){
        const e=rows[i];
        if(e.sourceType!=="talk.spoke" || !e.audience.includes(actorId)) continue;
        const words=object(e.payload).player;
        if(typeof words==="string" && relevant.some(t=>matches(t,words)))
          heard.push({source:e.sourceSequence,status:"player-statement-unverified",at:e.time,text:words});
      }
      return heard.reverse();
    }
    ctx.provide(PAST_VIEW,{
      player:()=>structuredClone(current(domain.read()).filter(r=>r.owner!=="actor" && r.kind!=="declined")),
      brief(key,actor){
        const t=eligible(key);
        if(t.tier==="private" || (actor!==null && t.actor!==actor)) throw Error("past_forbidden");
        return structuredClone({period:t.period,options:actor===null?t.options:[],heard:statements(t.actor,[t]),
          memories:actorRows(t.actor).filter(r=>r.topic===key)});
      },
    } satisfies PastView);
    ctx.provide(PAST_CONTEXT,{
      read(query){
        if(query.scope!=="actor" || !query.visibleCharacterIds.includes(query.actorId) || !opening.current()) return [];
        const {actorId,playerText}=query;
        const relevant=[...topics.values()].filter(t=>t.actor===actorId && matches(t,playerText));
        if(!relevant.length) return [];
        const fragment=(key:string,data:object,priority:number)=>({
          id:key,revision:"1",audience:{kind:"actor" as const,actorId},stability:"dynamic" as const,
          priority,required:false,text:JSON.stringify(data),
        });
        const memories=actorRows(actorId).flatMap((r,i)=>relevant.some(t=>t.id===r.topic)
          ?[fragment("memory-"+i,{status:r.kind==="fact"?"shared-history":"subjective-only",
            kind:r.kind,period:r.period,text:r.text},r.kind==="fact"?82:76)]:[]);
        const heard=statements(actorId,relevant).map(s=>fragment("heard-"+s.source,s,72));
        // Keep established facts ahead of subjective accounts even after many recollections.
        memories.reverse().sort((a,b)=>b.priority-a.priority);
        return [...memories.slice(0,12),...heard];
      },
    } satisfies ContextSourceV1);
  },
};
