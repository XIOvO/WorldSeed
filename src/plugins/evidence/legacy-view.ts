import {object,type PluginModule} from "../../sdk/index.ts";
import {EVIDENCE_V1,type EvidenceProjectorBinding,type EvidenceProjectorV1,type EvidenceRecord,type EvidenceV1} from "../../sdk/services/evidence.ts";
import {EVIDENCE_V2,type EventEvidenceV2,type EventEvidenceRecord} from "../../sdk/services/evidence-events.ts";
const bad=():never=>{throw Error("legacy_evidence_projection_invalid");};
const text=(v:unknown,max=160):string=>typeof v==="string"&&!!v.trim()&&v.length<=max?v:bad();

/** Optional read-only compatibility projection. No owner, cursor, store or raw log of its own. */
export function legacyEvidenceView(bindings:readonly EvidenceProjectorBinding[]):PluginModule{
  const sources=bindings.map(x=>({...x}));
  return {id:"evidence-legacy-view",version:"1.0.0",inject:[EVIDENCE_V2,...new Set(sources.map(s=>s.service))],provides:[EVIDENCE_V1],apply(ctx,config){
    const archive=ctx.get(EVIDENCE_V2) as EventEvidenceV2;
    if(new Set(sources.map(s=>s.eventType)).size!==sources.length||sources.some(s=>!archive.supports(s.eventType)||!/^world\.evidence-projector\.[a-z0-9-]+\.v1$/.test(s.service))||JSON.stringify(object(config).sources)!==JSON.stringify(sources))throw Error("legacy_evidence_config_invalid");
    const projectors=new Map(sources.map(s=>[s.eventType,ctx.get(s.service) as EvidenceProjectorV1]));
    function rows(record:EventEvidenceRecord):EvidenceRecord[]{
      const projector=projectors.get(record.sourceType);if(!projector)return [];
      const drafts=projector.project({sequence:record.sourceSequence,commandId:record.sourceCommandId,type:record.sourceType,payload:structuredClone(record.payload)});
      if(!Array.isArray(drafts)||drafts.length>256)return bad();const output=drafts.map(d=>{
        if(d.kind!=="utterance"||!record.audience.includes(d.recipientId)||!d.speaker||d.location!==record.location||!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(d.slot))return bad();
        const speaker=d.speaker.kind==="player"?{kind:"player" as const}:d.speaker.kind==="actor"?{kind:"actor" as const,actorId:text(d.speaker.actorId)}:bad();
        return {id:JSON.stringify([record.sourceSequence,d.recipientId,d.slot]),recipientId:text(d.recipientId),slot:d.slot,kind:"utterance" as const,speaker,text:text(d.text,4000),location:text(d.location),sourceSequence:record.sourceSequence,sourceType:record.sourceType,sourceCommandId:record.sourceCommandId};
      });if(new Set(output.map(r=>r.id)).size!==output.length)return bad();return output;
    }
    ctx.provide(EVIDENCE_V1,{cursor:()=>archive.cursor(),supports:t=>projectors.has(t),read(actorId){const id=text(actorId);return archive.read(id).flatMap(rows).filter(r=>r.recipientId===id);}} satisfies EvidenceV1);
  }};
}
