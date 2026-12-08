import {object,type WorldProfile} from "../sdk/index.ts";
import {dailyMemoryStore} from "../plugins/daily-memory/index.ts";
import {memoryRetrieval} from "../plugins/memory-retrieval/index.ts";
import {eventIdentityCif} from "../plugins/character-cif/evolution.ts";
import {evidenceQuotes} from "../plugins/evidence/quotes.ts";
import {DAILY_GENERATOR_V2} from "../sdk/services/daily-memory.ts";
import {COGNITION_REVIEW_V3,IDENTITY_AUDIT_V2} from "../sdk/services/identity-batch.ts";
import {DAILY_GENERATOR_V3,COGNITION_REVIEW_V4,IDENTITY_AUDIT_V3} from "../sdk/services/event-consumers.ts";
import type {EvidenceProjectorBinding} from "../sdk/services/evidence.ts";
import {EVIDENCE_V2} from "../sdk/services/evidence-events.ts";
type Entry=WorldProfile["plugins"][number];
/** New profile with no legacy utterance archive dependency. Only explicit providers are selected. */
export function eventConsumerWorld(base:WorldProfile,generator:Entry,reviewer:Entry,auditor:Entry):WorldProfile{
  const select=(legacy:string,current:string)=>{const rows=base.plugins.filter(p=>p.module.provides.includes(legacy)||p.module.provides.includes(current));if(rows.length!==1)throw Error("event_consumer_profile_invalid");return rows[0];};
  const oldGenerator=select(DAILY_GENERATOR_V2,DAILY_GENERATOR_V3),oldReviewer=select(COGNITION_REVIEW_V3,COGNITION_REVIEW_V4),oldAuditor=select(IDENTITY_AUDIT_V2,IDENTITY_AUDIT_V3),legacy=base.plugins.find(p=>p.module.id==="evidence-legacy-view"),cif=base.plugins.find(p=>p.module.id==="character-cif"&&p.module.version==="5.0.0");
  if(!legacy||!cif||!base.plugins.some(p=>p.module.provides.includes(EVIDENCE_V2))||!generator.module.provides.includes(DAILY_GENERATOR_V3)||!reviewer.module.provides.includes(COGNITION_REVIEW_V4)||!auditor.module.provides.includes(IDENTITY_AUDIT_V3))throw Error("event_consumer_profile_invalid");
  const sources=object(legacy.config).sources as unknown as EvidenceProjectorBinding[];
  const plugins=base.plugins.map(p=>{
    if(p===legacy)return {module:evidenceQuotes(sources),config:legacy.config};
    if(p===oldGenerator)return generator;if(p===oldReviewer)return reviewer;if(p===oldAuditor)return auditor;
    if(p===cif)return {...p,module:eventIdentityCif};
    if(p.module.id==="daily-memory")return {...p,module:dailyMemoryStore(String(object(p.config).cognitionSource),true,true)};
    if(p.module.id==="memory-retrieval")return {...p,module:memoryRetrieval(object(p.config).sources as string[],true)};
    return p;
  });
  return {id:`${base.id}-event-consumers`,plugins};
}
