import {object,type WorldProfile} from "../sdk/index.ts";
import {eventEvidenceStore} from "../plugins/evidence/events.ts";
import {legacyEvidenceView} from "../plugins/evidence/legacy-view.ts";
import {dialogueMetadata,DIALOGUE_METADATA} from "../plugins/evidence-dialogue/metadata.ts";
import {movementMetadata,MOVEMENT_METADATA} from "../plugins/navigation/evidence-metadata.ts";
import {eventTime} from "../plugins/world-clock/event-time.ts";
import type {EventMetadataBinding} from "../sdk/services/evidence-events.ts";
import type {EvidenceProjectorBinding} from "../sdk/services/evidence.ts";

/** New profile pin. Extra metadata services are supplied by their domain, not the archive. */
export function eventEvidenceWorld(base:WorldProfile,extra:readonly {module:WorldProfile["plugins"][number];bindings:readonly EventMetadataBinding[]}[]=[]):WorldProfile{
  const evidence=base.plugins.find(p=>p.module.id==="evidence"),clock=base.plugins.find(p=>p.module.id==="day-clock");
  if(!evidence||!clock||!base.plugins.some(p=>p.module.id==="dialogue-agent"&&p.module.version==="3.0.0"))throw Error("event_evidence_profile_invalid");
  const legacy=object(evidence.config).sources as unknown as EvidenceProjectorBinding[];
  const sources:EventMetadataBinding[]=[...(["talk.spoke","talk.actor-spoke","talk.invited","talk.invitation-answered"].map(eventType=>({eventType,service:DIALOGUE_METADATA}))),...(["move.departed","move.arrived"].map(eventType=>({eventType,service:MOVEMENT_METADATA}))),...extra.flatMap(x=>x.bindings)];
  const plugins:WorldProfile["plugins"][number][]=[];
  for(const p of base.plugins){if(p===clock){plugins.push(p,{module:eventTime,config:clock.config});}else if(p===evidence){plugins.push({module:dialogueMetadata,config:null},{module:movementMetadata,config:null},...extra.map(x=>x.module),{module:eventEvidenceStore(sources),config:{sources:sources.map(x=>({...x}))}},{module:legacyEvidenceView(legacy),config:{sources:legacy.map(x=>({...x}))}});}else plugins.push(p);}
  return {id:`${base.id}-event-evidence`,plugins};
}
