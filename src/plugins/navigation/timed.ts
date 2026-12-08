import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { TRAVEL_V1, type TravelRoute, type TravelV1 } from "../../sdk/services/timed-action.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import {ACTIVITY_CLOCK_V1,type ActivityClockV1,type ActivityCompletionV1} from "../../sdk/services/activity-clock.ts";
import {TRAVEL_ACTIVITY_V1,type TravelActivityV1} from "../../sdk/services/travel-activity.ts";
export const NAVIGATION_COMPLETION_V1="world.activity-completion.navigation.v1";

/** Separate cold owner: no instantaneous move.go or duplicate location state. */
function makeTimedNavigation(generic=false):PluginModule{return {id:"navigation",version:generic?"3.0.0":"2.0.0",inject:[DOMAIN_REGISTRY,WORLD_CLOCK_V1,...(generic?[ACTIVITY_CLOCK_V1]:[])],provides:[LOCATION_V1,TRAVEL_V1,...(generic?[NAVIGATION_COMPLETION_V1,TRAVEL_ACTIVITY_V1]:[])],apply(ctx,config){
  const c=object(config),graph=object(c.locations),times=object(c.durations),initial=string(c.start),positions=object(c.positions);
  const clock=ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
  const activityClock=generic?ctx.get(ACTIVITY_CLOCK_V1) as ActivityClockV1:undefined;
  if(!Object.hasOwn(graph,initial))throw Error("travel_config_invalid");
  for(const [from,exits] of Object.entries(graph)){
    if(!from.trim()||from.length>48||from.startsWith("travel:")||!Array.isArray(exits)||new Set(exits).size!==exits.length||exits.some(to=>typeof to!=="string"||!Object.hasOwn(graph,to)))throw Error("travel_config_invalid");
    const row=object(times[from]);
    if(exits.some(to=>{const n=row[String(to)];return typeof n!=="number"||!Number.isSafeInteger(n)||n<1||n>86400;}))throw Error("travel_config_invalid");
  }
  if(Object.values(positions).some(p=>typeof p!=="string"||!Object.hasOwn(graph,p)))throw Error("travel_config_invalid");
  const route=(s:Json)=>object(s).route as unknown as TravelRoute|null;
  const at=(s:Json)=>string(object(s).location);
  const visible=(s:Json)=>{const r=route(s);return r?(r.companion?[r.companion]:[]):Object.keys(object(object(s).positions)).filter(a=>object(object(s).positions)[a]===at(s)).sort();};
  const duration=(s:Json,to:string)=>{if(route(s)||!(graph[at(s)] as string[]).includes(to))throw Error("destination_unreachable");return Number(object(times[at(s)])[to]);};
  const domain=domainRegistry(ctx).register({namespace:"move",initial:{location:initial,positions,route:null},commands:{
    "move.depart":(s,p)=>{const x=object(p),to=string(x.destination),id=string(x.id),companion=x.companion;
      if(companion!==null&&(typeof companion!=="string"||!visible(s).includes(companion)))throw Error("companion_unavailable");
      const seconds=duration(s,to),now=clock.view();
      if(now.activity?.id!==id||now.activity.endSecond!==now.second+seconds)throw Error("travel_clock_mismatch");
      if(activityClock&&activityClock.view().activity?.completionService!==NAVIGATION_COMPLETION_V1)throw Error("travel_clock_mismatch");
      return [{type:"move.departed",payload:{id,from:at(s),to,companion,endSecond:now.activity.endSecond}}];},
    "move.finish":(s,p)=>{const r=route(s),now=clock.view();if(!r||object(p).id!==r.id||now.activity||now.second!==r.endSecond)throw Error("travel_clock_mismatch");return [{type:"move.arrived",payload:{from:r.from,to:r.to,companion:r.companion,id:r.id}}];},
  },reducers:{
    "move.departed":(s,p)=>({...object(s),route:p}),
    "move.arrived":(s,p)=>{const r=route(s);if(!r||object(p).id!==r.id)throw Error("travel_route_invalid");const next={...object(object(s).positions)};if(r.companion)next[r.companion]=r.to;return {location:r.to,positions:next,route:null};},
  }});
  ctx.effect(()=>domain.dispose);
  const current=()=>{const s=domain.read(),r=route(s);return r?`travel:${r.from}→${r.to} (${r.id})`:at(s);};
  ctx.provide(LOCATION_V1,{current,view(){const s=domain.read();return {location:current(),exits:route(s)?[]:[...(graph[at(s)] as string[])]};}} satisfies LocationV1);
  ctx.provide(TRAVEL_V1,{route:()=>route(domain.read()),visible:()=>visible(domain.read()),duration:to=>duration(domain.read(),to)} satisfies TravelV1);
  if(generic){ctx.provide(NAVIGATION_COMPLETION_V1,{namespace:"move",finish(a){const r=route(domain.read());if(!r||r.id!==a.id||r.endSecond!==a.endSecond||a.completionService!==NAVIGATION_COMPLETION_V1)throw Error("travel_clock_mismatch");return {type:"move.finish",payload:{id:r.id}};}} satisfies ActivityCompletionV1);
  ctx.provide(TRAVEL_ACTIVITY_V1,{start(id,to){return {id,label:`Travel to ${to}`,seconds:duration(domain.read(),to),completionService:NAVIGATION_COMPLETION_V1};}} satisfies TravelActivityV1);}
}};}
export const timedNavigation=makeTimedNavigation();
export const activityNavigation=makeTimedNavigation(true);
