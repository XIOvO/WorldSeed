import {randomUUID} from "node:crypto";
import {object,type Json,type PluginModule,type WorldProfile} from "../sdk/index.ts";
import {OPENING_V1} from "../sdk/services/opening.ts";
import {PERCEPTION_V1} from "../sdk/services/perception.ts";
import type {ContextSourceBinding} from "../sdk/services/context.ts";
import {contextBuilder} from "../plugins/context-builder/index.ts";
import {backstory,PAST_CONTEXT,PAST_VIEW,PAST_WRITE,type PastView,type PastTopic,type Perspective} from "../plugins/backstory/index.ts";
import type {openPlayerWorld} from "./player-world.ts";

export function withBackstory<T extends WorldProfile>(base:T,topics:PastTopic[],provider:PluginModule=backstory) {
  const opening=base.plugins.find(p=>p.module.provides.includes(OPENING_V1));
  const relationships=opening && object(opening.config).relationships;
  const plugins=[...base.plugins];
  const index=plugins.findIndex(p=>p.module.id==="context-builder");
  if(!Array.isArray(relationships) || index<0 || !provider.provides.includes(PAST_VIEW) ||
     !provider.provides.includes(PAST_CONTEXT)) throw Error("past_binding_invalid");
  const configured=topics.map(t=>{
    const row=relationships.find(r=>object(r).actor===t.actor);
    const options=row && object(row).options;
    const chosen=Array.isArray(options) && options.find(o=>object(o).id===t.relation);
    const fields=chosen && object(chosen).fields;
    if(!row || !Array.isArray(fields) || !fields.includes("name")) throw Error("past_relation_invalid");
    return {...t,field:object(row).id};
  });
  const builder=plugins[index],config=object(builder.config);
  const sources:ContextSourceBinding[]=[...config.sources as unknown as ContextSourceBinding[],{service:PAST_CONTEXT,scope:"actor"}];
  plugins.splice(index,1,{module:provider,config:{topics:structuredClone(configured)}},
    {module:contextBuilder(sources,builder.module.inject.includes(PERCEPTION_V1)),
      config:{...config,sources:sources.map(s=>({...s}))}});
  return {...base,id:base.id+"-backstory",plugins};
}

type Recall={kind:Perspective;text:string};
type PickOption={kind:"pick";option:string};
type Brief=ReturnType<PastView["brief"]>;
type Generator<T>=(input:Brief,signal?:AbortSignal)=>Promise<T>;
type Host=Awaited<ReturnType<typeof openPlayerWorld>>["host"];

// The trusted application binds role, topic and target before invoking any generator.
// Give a player UI only the player port, and a model only its brief.
export function pastSession(host:Host){
  const view=host.service<PastView>(PAST_VIEW);
  if(!view) return undefined;
  async function write(author:"player"|"actor"|"gm",actor:string|null,topic:string,
    generate:()=>Promise<Json>,signal?:AbortSignal){
    const request=host.prepare({id:"past:"+randomUUID(),type:PAST_WRITE,payload:{author,actor,topic}},signal);
    if(request.kind==="committed") return;
    try{
      const candidate=await generate();
      signal?.throwIfAborted();
      host.executePrepared(request.ticket,candidate);
    } finally {try{host.cancelPrepared(request.ticket);}catch{/* closed session */}}
  }
  return {
    actor:(actor:string,topic:string,generate:Generator<Recall>,signal?:AbortSignal)=>{
      if(!actor) throw Error("past_forbidden");
      return write("actor",actor,topic,()=>generate(view.brief(topic,actor),signal),signal);
    },
    gm:(topic:string,generate:Generator<Recall|PickOption>,signal?:AbortSignal)=>
      write("gm",null,topic,()=>generate(view.brief(topic,null),signal),signal),
    player:{
      read:()=>view.player(),
      remember:(topic:string,kind:"private"|"account",text:string)=>
        write("player",null,topic,async()=>({kind,text})),
      establish:(topic:string,option:string)=>write("player",null,topic,async()=>({kind:"pick",option})),
      resolve:(topic:string,option:string,accept:boolean)=>{
        if(typeof accept!=="boolean") throw Error("past_invalid");
        return write("player",null,topic,async()=>({kind:accept?"accept":"decline",option}));
      },
    },
  };
}
