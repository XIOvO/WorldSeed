import {DOMAIN_REGISTRY,domainRegistry,object,type Event,type Json,type PluginModule} from "../../sdk/index.ts";
import {PREPARED_REGISTRY,type PreparedRegistry} from "../../sdk/services/prepared.ts";
import {EVIDENCE_V2,EVIDENCE_EVENT_DELIVER,type EventEvidenceV2,type EventEvidenceRecord,type EventMetadataBinding,type EventMetadataProjectorV1,type EventTime} from "../../sdk/services/evidence-events.ts";

const bad=():never=>{throw Error("event_evidence_invalid");};
const text=(v:unknown,max=160):string=>typeof v==="string"&&!!v.trim()&&v.length<=max?v:bad();
const num=(v:unknown,min=0):number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min?v:bad();
const typePattern=/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
function time(v:Json):EventTime|null{if(v===null)return null;const x=object(v),second=num(x.second),day=num(x.day,1),date=text(x.date),t=text(x.time),epoch=Date.parse(date+"T00:00:00Z");if(day!==Math.floor(second/86400)+1||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(epoch)||new Date(epoch).toISOString().slice(0,10)!==date||!/^\d{2}:\d{2}:\d{2}$/.test(t)||t!==new Date((second%86400)*1000).toISOString().slice(11,19))return bad();return {second,day,date,time:t};}
function state(v:Json){const s=object(v);if(s.schemaVersion!==2||!Array.isArray(s.records))return bad();return {cursor:num(s.cursor),records:s.records as unknown as EventEvidenceRecord[]};}
function event(v:Json):Event{const p=object(v);if(Object.keys(p).length!==4||!Object.hasOwn(p,"payload"))return bad();return {sequence:num(p.sequence,1),commandId:text(p.commandId,1000),type:text(p.type),payload:p.payload};}

/** Archive one actual committed event. Only generic metadata/shape checks here. */
export function eventEvidenceStore(bindings:readonly EventMetadataBinding[]):PluginModule{
  const sources=bindings.map(x=>({...x}));
  return {id:"evidence",version:"2.0.0",inject:[DOMAIN_REGISTRY,PREPARED_REGISTRY,...new Set(sources.map(s=>s.service))],provides:[EVIDENCE_V2],apply(ctx,config){
    const c=object(config);if(!sources.length||sources.length>128||new Set(sources.map(s=>s.eventType)).size!==sources.length||sources.some(s=>!typePattern.test(s.eventType)||s.eventType.startsWith("evidence.")||!/^world\.evidence-metadata\.[a-z0-9-]+\.v1$/.test(s.service))||JSON.stringify(c.sources)!==JSON.stringify(sources))throw Error("event_evidence_config_invalid");
    const projectors=new Map(sources.map(s=>[s.eventType,ctx.get(s.service) as EventMetadataProjectorV1]));
    const domain=domainRegistry(ctx).register({namespace:"evidence",initial:{schemaVersion:2,cursor:0,records:[]},commands:{},reducers:{"evidence.event-delivered":(current,payload)=>{const s=state(current),p=object(payload),cursor=num(p.sourceSequence,1);if(cursor<=s.cursor)return bad();return {schemaVersion:2,cursor,records:[...s.records,p.record]} as unknown as Json;}}});ctx.effect(()=>domain.dispose);
    const registry=ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
    const dispose=registry.register(EVIDENCE_EVENT_DELIVER,(current,request,candidate)=>{
      if(candidate!==null)return bad();const r=object(request),source=event(r.event),s=state(current);if(source.sequence<=s.cursor)return bad();const projector=projectors.get(source.type);if(!projector)return bad();const m=projector.project(structuredClone(source));
      if(!m||!Array.isArray(m.audience)||m.audience.length>128||new Set(m.audience).size!==m.audience.length||!Array.isArray(m.participants)||m.participants.length>129)return bad();
      const audience=m.audience.map(a=>text(a)),participants=m.participants.map(p=>p.kind==="player"?{kind:"player" as const}:p.kind==="actor"?{kind:"actor" as const,actorId:text(p.actorId)}:bad());
      if(new Set(participants.map(p=>JSON.stringify(p))).size!==participants.length)return bad();
      const record:EventEvidenceRecord={id:String(source.sequence),sourceSequence:source.sequence,sourceCommandId:source.commandId,sourceType:source.type,payload:source.payload,time:time(r.time),location:m.location===null?null:text(m.location),audience,participants};
      return [{type:"evidence.event-delivered",payload:{sourceSequence:source.sequence,record} as unknown as Json}];
    });ctx.effect(()=>dispose);
    ctx.provide(EVIDENCE_V2,{cursor:()=>state(domain.read()).cursor,supports:t=>projectors.has(t),read(actorId){const id=text(actorId);return state(domain.read()).records.filter(r=>r.audience.includes(id));}} satisfies EventEvidenceV2);
  }};
}
