import {readFileSync,statSync} from "node:fs";
import {join} from "node:path";

let sourceCache:{file:string;version:string;rows:unknown}|undefined;

export function sceneSource(dir:string, world:string, event:string, enabled:boolean, order=1) {
  if(!enabled) return;
  try {
    const file=join(dir,"scene-slices.json");
    const stat=statSync(file);
    if(stat.size>16*1024*1024)return;
    const version=[stat.size,stat.mtimeMs,stat.ctimeMs,stat.ino].join("-");
    if(sourceCache?.file!==file || sourceCache.version!==version){
      const rows:unknown=JSON.parse(readFileSync(file,"utf8").replace(/^\uFEFF/,""));
      sourceCache={file,version,rows};
    }
    const rows=sourceCache.rows;
    if(!Array.isArray(rows))return;
    const baseWorld = (id: unknown) => typeof id === "string"
      ? id.replace(/(?:-social)?(?:-hybrid|-model-(?:hybrid|json))$/i, "")
      : "";
    const targetBase = baseWorld(world);
    const hits=rows.filter(r=>(r?.worldId===world || (targetBase && baseWorld(r?.worldId)===targetBase)) && r.eventId===event && (r.order??1)===order);
    const content=hits[0]?.content;
    if(hits.length===1 && typeof content==="string" && content.trim() && content.length<=8000)
      return {event,order,content};
  } catch { /* Optional local reference. */ }
}

export function findRoute(graph:Record<string,string[]>|undefined, start:string, exits:string[], goal:string) {
  if(!goal || goal===start)return [];
  const paths=new Map([[start,[] as string[]]]);
  for(const [at,path] of paths){
    if(path.length>=10)continue;
    for(const next of at===start?exits:graph && Object.hasOwn(graph,at)?graph[at]:[]){
      if(paths.has(next))continue;
      const route=[...path,next];
      if(next===goal)return route;
      paths.set(next,route);
    }
  }
  return [];
}

export function speakers(actors:string[], text:string, nominated:unknown, lead?:string){
  const named=actors.filter(a=>text.includes(a));
  if(named.length)return named.slice(0,2);
  const valid=Array.isArray(nominated)?actors.filter(a=>nominated.includes(a)):[];
  if(valid.length)return valid.slice(0,2);
  return lead && actors.includes(lead)?[lead]:[];
}

export function witnesses(events:readonly {type:string;payload:unknown}[], actor:string){
  return events.flatMap(e=>{
    if(e.type!=="wsp.observed")return [];
    const p=e.payload as {audience?:unknown;action?:unknown;location?:unknown;at?:unknown};
    if(!Array.isArray(p?.audience) || !p.audience.includes(actor) || typeof p.action!=="string")return [];
    return [{text:("目击玩家动作 · "+p.at+" · "+p.location+" · "+p.action).slice(0,320)}];
  }).slice(-8).reverse();
}

export function companionFor(text:string, actors:string[], proposed?:unknown){
  const match=/(?:跟着|跟随|跟上|跟了上去|随同|同行|一起去|一起走)/u.exec(text);
  if(!match || /别跟|不跟|没跟|不想|假如|如果|要是|拒绝|打算|想象|不要|并未|没有/u.test(text)) return;
  const names=actors.filter(a=>text.includes(a));
  if(names.length===1)return names[0];
  if(names.length>1)return;
  if(typeof proposed==="string" && actors.includes(proposed))return proposed;
  if(actors.length===1 && /跟了上去|跟上去|跟着[他她]|跟随[他她]/u.test(text))return actors[0];
}
