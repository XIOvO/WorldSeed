import { flaggedCommissionCampus } from "../commission-campus.ts";
import { object,type Json,type WorldProfile } from "../../sdk/index.ts";
import { validate,type Pack,type Row } from "./format.ts";
import { describe } from "./store.ts";

type Entry=WorldProfile["plugins"][number];
const results=new Map([
  ["paper",["commission.completed","paper-form-completed"]],
  ["online",["commission.completed","online-form-adopted"]],
  ["declined",["commission.declined","request-withdrawn"]],
  ["elsewhere",["commission.fulfilled-elsewhere","already-completed"]]
]);
export function campusProfile(pack:Pack,decision:Entry,interpreter:Entry):WorldProfile {
  validate(pack);
  const preset=pack.presets[0],h=pack.hooks[0];
  const get=(kind:string,id:string)=>pack[kind].find(r=>r.id===id)!;
  const place=(id:string)=>get("locations",id)?.name;
  const start="2025-04-08T08:00:00";
  if(pack.presets.length!==1 || pack.hooks.length!==1 || preset.hooks[0]!==h.id || preset.at!==start ||
    place(preset.location)!=="图书馆" || h.delivery!=="commission" || !h.retryAt || h.after.length ||
    h.priority!==0 || h.cooldownSeconds!==0 || h.opens<start || !h.requires.length ||
    place(h.location)!=="教室" || place(h.work)!=="图书馆" || h.participants.length!==2 ||
    !h.participants.includes(h.requester) || !h.participants.every((id:string)=>preset.characters.includes(id)) ||
    get("characters",h.requester).name!=="班长" || !h.participants.some((id:string)=>get("characters",id).name==="同桌"))
    throw Error("unsupported campus opening or hook");
  const outcomeRows=h.outcomes.map((id:string)=>get("outcomes",id)) as Row[];
  if(outcomeRows.length!==4 || ![...results.keys()].every(k=>outcomeRows.some(r=>r.result===k)))
    throw Error("campus requires paper/online/declined/elsewhere");
  const notices=pack.calendar.map(({id,title,at})=>{
    if(!at.startsWith("2025-04-08T")||at<=start) throw Error("unsupported campus notice "+id);
    return {id,title,at:(Date.parse(at+"Z")-Date.parse("2025-04-08T00:00:00Z"))/1000};
  });
  const definitions=pack.flags.map(({id,initial})=>({id,kind:"boolean",initial}));
  const bindings:Json[]=pack.flags.filter(f=>f.notice).map(f=>({
    event:"schedule.opened",where:{id:"notice:"+f.notice},flag:f.id,value:true
  }));
  const labels:Record<string,string>={};
  for(const row of outcomeRows){
    const [event,result]=results.get(row.result)!;
    labels[result]=row.text;
    for(const flag of row.setFlags) bindings.push({event,where:{id:h.id,result},flag,value:true});
  }
  const all=[...h.requires,...h.excludes].map(flag=>({flag,equals:h.requires.includes(flag)}));
  const base=flaggedCommissionCampus(decision,interpreter,h.id);
  function configure(entry:Entry):Json{
    switch(entry.module.id){
      case "world-schedule":return {trips:[],notices};
      case "story-flags":return {definitions,bindings};
      case "commission":return {...object(entry.config),id:h.id,title:h.title,closes:h.closes,
        profile:get("characters",h.requester).description,motive:h.background+" "+h.motivation};
      case "story-commission-opportunity":return {node:h.id,retryAt:h.retryAt};
      case "story":{
        const cfg=object(entry.config),life=object(cfg.lifecycle);
        const old=object((life.nodes as Json[])[0]);
        const effects=(old.effects as Json[]).map(e=>{
          const effect=object(e);
          return {...effect,entity:h.id,...(effect.results?{results:Object.fromEntries(Object.keys(object(effect.results)).map(k=>[k,labels[k]]))}:{})};
        });
        return {...cfg,nodes:[{id:h.id,opens:h.opens,closes:h.closes,when:{all}}],
          lifecycle:{...life,nodes:[{...old,condition:h.id,deadline:h.closes,effects}]}};
      }
      default:return entry.config;
    }
  }
  return {...base,id:"wsp-"+describe(pack).digest.slice(0,40),plugins:base.plugins.map(e=>({...e,config:configure(e)}))};
}
