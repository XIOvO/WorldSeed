import {DOMAIN_REGISTRY,domainRegistry,object,string,type PluginModule,type Json} from "../../sdk/index.ts";
import {PREPARED_REGISTRY,type PreparedRegistry} from "../../sdk/services/prepared.ts";
import type {ContextSourceV1} from "../../sdk/services/context.ts";
import {OPENING_V1,type OpeningV1} from "../../sdk/services/opening.ts";

export const REFERENCE_SOURCE="world.context-source.wsp-cif.v1";
export const ARCHIVE="world.wsp-cif.v1";
export const GENERATE="portraits.generate";
export type Section={section:string;text:string};
export type Portrait={id:string;name:string;level:string;entries:Section[]};
export interface Archive{read(id:string):Portrait|undefined}
type Config={actors:{id:string;name:string;occupied:string[];dated?:{at:string;section:string}[];active:boolean}[];tiers:{id:string;sections:string[]}[]};
const invalid=():never=>{throw Error("cif_candidate_invalid");};
function parse(state:Json){
  if(!Array.isArray(state)) return invalid();
  return state as Portrait[];
}
export const portraits:PluginModule={
  id:"wsp-cif",version:"1.0.0",inject:[DOMAIN_REGISTRY,PREPARED_REGISTRY,OPENING_V1],provides:[REFERENCE_SOURCE,ARCHIVE],
  apply(ctx,config){
    const {actors,tiers}=object(config) as Config;
    const opening=ctx.get(OPENING_V1) as OpeningV1;
    const domain=domainRegistry(ctx).register({namespace:"portraits",initial:[],commands:{},
      reducers:{"portraits.generated":(state,payload)=>[
        ...parse(state).filter(p=>p.id!==object(payload).id),payload
      ]}});
    ctx.effect(()=>domain.dispose);
    const release=(ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(GENERATE,(state,input,candidate)=>{
      const rows=parse(state),request=object(input);
      const id=string(request.id),name=string(request.name),level=string(request.level);
      const actor=actors.find(a=>a.id===id),old=rows.find(p=>p.id===id),tier=tiers.find(t=>t.id===level);
      if(!opening.current()||!tier||!/^[a-z][a-z0-9-]{0,47}$/.test(id)||!name.trim()||name.length>80||
        (actor&&(!actor.active||actor.name!==name))||(old&&old.name!==name)||(!old&&rows.length>=128)||
        [...actors,...rows].some(a=>a.id!==id&&a.name===name)) return invalid();
      const prior=old?.entries??[];
      const opened=opening.current()!;
      const cutoff=opened.date+"T"+opened.time;
      const missing=tier.sections.filter(k=>!actor?.occupied.includes(k)&&
        !actor?.dated?.some(d=>d.section===k&&d.at<=cutoff)&&!prior.some(s=>s.section===k));
      if(!missing.length||!Array.isArray(candidate)||candidate.length!==missing.length) return invalid();
      const entries=candidate.map((item,i)=>{
        const row=object(item),text=string(row.text).trim();
        if(Object.keys(row).length!==2||row.section!==missing[i]||!text||text.length>360||/[\x00-\x08\x0b-\x1f]/.test(text))
          return invalid();
        return {section:missing[i],text};
      });
      return [{type:"portraits.generated",payload:{id,name,level,entries:[...prior,...entries]}}];
    });
    ctx.effect(()=>release);
    ctx.provide(ARCHIVE,{read(id){return structuredClone(parse(domain.read()).find(p=>p.id===id));}} satisfies Archive);
    ctx.provide(REFERENCE_SOURCE,{read(q){
      if(q.scope!=="actor"||!q.visibleCharacterIds.includes(q.actorId)) return [];
      const actor=actors.find(a=>a.active&&a.name===q.actorId);
      const record=actor&&parse(domain.read()).find(p=>p.id===actor.id);
      return (record?.entries??[]).map(e=>({id:"generated-"+e.section,revision:"1",
        audience:{kind:"actor" as const,actorId:q.actorId},stability:"long-term" as const,
        priority:65,required:false,text:"角色补充设定（当前认知和经历优先） "+e.section+" · "+e.text}));
    }} satisfies ContextSourceV1);
  }
};
