import {object,type PluginModule} from "../../sdk/index.ts";
import type {EvidenceProjectorBinding,EvidenceProjectorV1} from "../../sdk/services/evidence.ts";
import {EVIDENCE_QUOTES_V1,type EvidenceQuotesV1} from "../../sdk/services/event-consumers.ts";
/** Reuse explicitly bound literal-speech projectors only; no legacy archive dependency. */
export function evidenceQuotes(bindings:readonly EvidenceProjectorBinding[]):PluginModule{
  const sources=bindings.map(x=>({...x}));return {id:"evidence-quotes",version:"1.0.0",inject:[...new Set(sources.map(x=>x.service))],provides:[EVIDENCE_QUOTES_V1],apply(ctx,config){
    if(JSON.stringify(object(config).sources)!==JSON.stringify(sources)||new Set(sources.map(x=>x.eventType)).size!==sources.length)throw Error("evidence_quotes_invalid");
    const projectors=new Map(sources.map(s=>[s.eventType,ctx.get(s.service) as EvidenceProjectorV1]));
    ctx.provide(EVIDENCE_QUOTES_V1,{playerStatements(record,actorId){if(!record.audience.includes(actorId))return [];const p=projectors.get(record.sourceType);if(!p)return [];
      const rows=p.project({sequence:record.sourceSequence,commandId:record.sourceCommandId,type:record.sourceType,payload:structuredClone(record.payload)});
      if(!Array.isArray(rows)||rows.length>256||rows.some(r=>r.kind!=="utterance"||!record.audience.includes(r.recipientId)||typeof r.text!=="string"||!r.text.trim()||r.text.length>4000))throw Error("evidence_quotes_invalid");
      return [...new Set(rows.filter(r=>r.recipientId===actorId&&r.speaker.kind==="player").map(r=>r.text))];
    }} satisfies EvidenceQuotesV1);
  }};
}
