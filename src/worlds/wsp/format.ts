import { parseStoryTime } from "../../sdk/services/story.ts";

type Fields = Record<string,string>;
const common = {id:"id", origin:"canon|inference|design", refs:"*references"};
export const tables: Record<string,Fields> = {
  manifest:{format:"wsp-1", id:"id", version:"version", title:"text", mode:"canon|sandbox"},
  "sources/sources":{id:"id", title:"text", edition:"text"},
  "sources/references":{id:"id", source:"@sources", locator:"text"},
  "entities/characters":{name:"text", description:"text","location?":"@locations","outreachHour?":"int","outreachReason?":"text"},
  "entities/locations":{name:"text", description:"text","exits?":"*locations","travelSeconds?":"int"},
  "entities/organizations":{name:"text", members:"*characters"},
  "entities/items":{name:"text", description:"text"},
  "world/settings":{text:"text"},
  "world/calendar":{title:"text", at:"time"},
  "world/rules":{text:"text"},
  "canon/events":{"requires?":"*flags","excludes?":"*flags",text:"text", participants:"*characters", location:"@locations", "at?":"time"},
  "canon/facts":{text:"text","event?":"@events"},
  "story/flags":{initial:"bool","notice?":"@calendar",description:"text"},
  "story/hooks":{title:"text", background:"text", motivation:"text", requester:"@characters",
    participants:"+characters", location:"@locations", "work?":"@locations", opens:"time", closes:"time",
    "retryAt?":"time", delivery:"commission|encounter|message|milestone", priority:"int", cooldownSeconds:"int",
    requires:"*flags", excludes:"*flags", after:"*outcomes", outcomes:"+outcomes","event?":"@events"},
  "story/outcomes":{text:"text","action?":"text",result:"paper|online|declined|elsewhere|custom",setFlags:"*flags"},
  "story/arcs":{title:"text",hooks:"+hooks"},
  "relations/relationships":{from:"@characters",to:"@characters",text:"text"},
  "relations/cognitions":{owner:"@characters",fact:"@facts",belief:"text",since:"time"},
  "characters/cif":{owner:"@characters",asOf:"time",section:"text",text:"text"},
  "characters/corpus":{owner:"@characters",context:"text",text:"text"},
  "openings/presets":{title:"text",at:"time",location:"@locations",characters:"*characters",hooks:"*hooks"},
  "characters/templates/structure":{guide:"text"},
  "characters/templates/examples":{section:"@structure",role:"text",text:"text","availableFrom?":"time"},
  "characters/templates/tiers":{sections:"+structure"}
};
export type Row = {id:string; [key:string]:any};
export type Pack = Record<string,Row[]>;
const patterns:Record<string,string> = {
  id:"^[a-z][a-z0-9-]{0,47}$",version:"^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$",
  time:"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}$", text:"\\S"
};
const list = (t:string)=> t.startsWith("*") || t.startsWith("+");
function spec(t:string):any {
  if(list(t)) return {type:"array",items:spec("id"),uniqueItems:true,minItems:t.startsWith("+")?1:0,maxItems:1024};
  if(t==="bool") return {type:"boolean"};
  if(t==="int") return {type:"integer",minimum:0,maximum:2147483647};
  if(t.startsWith("@")) t="id";
  return {type:"string",maxLength:16384,...(patterns[t]?{pattern:patterns[t]}:{enum:t.split("|")})};
}
export function kind(path:string){return path.split("/").at(-1)!;}
function fields(path:string):Fields {
  if(path==="manifest"||path.startsWith("sources/")) return tables[path];
  const f:Fields={...common,...tables[path]};
  if(["settings","rules","relationships","facts","events","locations","organizations","items"].includes(kind(path)))
    Object.assign(f,{"public?":"bool","knownBy?":"+characters","availableFrom?":"time"});
  if(kind(path)==="corpus") f["availableFrom?"]="time";
  return f;
}
export function schema(){
  return {$schema:"https://json-schema.org/draft/2020-12/schema",$defs:Object.fromEntries(Object.keys(tables).map(path=>{
    const entries=Object.entries(fields(path));
    return [kind(path),{type:"object",additionalProperties:false,
      required:entries.filter(([k])=>!k.endsWith("?")).map(([k])=>k),
      properties:Object.fromEntries(entries.map(([k,t])=>[k.replace(/\?$/,""),spec(t)]))}];
  })),anyOf:Object.keys(tables).map(path=>({$ref:"#/$defs/"+kind(path)}))};
}
function valid(t:string,v:any):boolean {
  const s=spec(t);
  if(list(t)) return Array.isArray(v)&&v.length>=s.minItems&&v.length<=s.maxItems&&new Set(v).size===v.length&&v.every(x=>valid("id",x));
  if(t==="bool") return typeof v==="boolean";
  if(t==="int") return Number.isInteger(v)&&v>=0&&v<=s.maximum;
  if(typeof v!=="string" || [...v].length>s.maxLength) return false;
  if(t==="time") try{parseStoryTime(v);}catch{return false;}
  return s.enum?s.enum.includes(v):new RegExp(s.pattern).test(v);
}
export function validate(data:Pack){
  const ids=new Map<string,Set<string>>();
  const refs:[string,string,string][]=[];
  if(data.manifest?.length!==1) throw Error("manifest required");
  for(const path of Object.keys(tables)){
    const key=kind(path), seen=new Set<string>(), rules=fields(path);
    ids.set(key,seen);
    if(path.startsWith("characters/templates/")&&!Object.hasOwn(data,key)) data[key]=[];
    for(const [i,row] of data[key].entries()){
      const loc=path+"#"+(i+1);
      if(!row||typeof row!=="object"||Array.isArray(row)) throw Error(loc+" object required");
      for(const k of Object.keys(row)) if(!Object.hasOwn(rules,k)&&!Object.hasOwn(rules,k+"?") || k.endsWith("?")) throw Error(loc+" unknown "+k);
      for(const [field,t] of Object.entries(rules)){
        const k=field.replace(/\?$/,"");
        if(field!==k&&!Object.hasOwn(row,k)) continue;
        if(!valid(t,row[k])) throw Error(loc+" invalid "+k+" expected "+t);
        if(list(t)||t.startsWith("@")) for(const id of list(t)?row[k]:[row[k]]) refs.push([loc+"."+k,t.slice(1),id]);
      }
      if(seen.has(row.id)) throw Error(loc+" duplicate "+row.id);
      if(row.public&&row.knownBy) throw Error(loc+" visibility conflict");
      seen.add(row.id);
      if(row.refs && row.origin!=="design"&&!row.refs.length) throw Error(loc+" missing evidence");
    }
  }
  for(const [loc,key,id] of refs) if(!ids.get(key)?.has(id)) throw Error(loc+" missing "+key+"/"+id);
  if(data.manifest[0].mode==="canon" && (!data.hooks.length||!data.presets.some(p=>p.hooks.length))) throw Error("canon requires hooks and opening");
  for(const actor of data.characters){
    if((actor.outreachHour===undefined)!==(actor.outreachReason===undefined)||actor.outreachHour>23||actor.outreachReason?.length>240)
      throw Error(actor.id+" invalid outreach");
  }
  const levels=["light","standard","full"];
  let previous:string[]=[];
  for(const id of levels){
    const tier=data.tiers.find(t=>t.id===id);
    if(!tier) continue;
    if(tier.sections.length>24||previous.some(k=>!tier.sections.includes(k))) throw Error("invalid CIF tier "+id);
    previous=tier.sections;
  }
  if(data.tiers.some(t=>!levels.includes(t.id))||data.structure.some(s=>s.guide.length>320)||
    data.examples.some(e=>e.role.length>120||e.text.length>500)) throw Error("invalid CIF template");
  for(const event of data.events){
    if(event.requires?.some((id:string)=>event.excludes?.includes(id))) throw Error(event.id+" flag conflict");
  }
  const owner=new Map<string,string>();
  for(const h of data.hooks){
    if(h.opens>=h.closes || h.retryAt && !(h.opens<h.retryAt&&h.retryAt<h.closes)) throw Error(h.id+" invalid window");
    if(h.requires.some((x:string)=>h.excludes.includes(x))) throw Error(h.id+" flag conflict");
    for(const id of h.outcomes){
      if(owner.has(id)) throw Error("multiple owners "+id);
      owner.set(id,h.id);
    }
  }
  if(owner.size!==data.outcomes.length) throw Error("orphan outcome");
  const pending=new Set<string>(),done=new Set<string>(),hooks=new Map(data.hooks.map(h=>[h.id,h]));
  function visit(id:string){
    if(done.has(id)) return;
    if(pending.has(id)) throw Error("hook cycle "+id);
    pending.add(id);
    for(const out of hooks.get(id)!.after) visit(owner.get(out)!);
    pending.delete(id); done.add(id);
  }
  for(const id of hooks.keys()) visit(id);
  return data;
}

