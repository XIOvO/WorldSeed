import { object, type Json, type WorldProfile } from "../sdk/index.ts";
import { timedNavigation } from "../plugins/navigation/timed.ts";
import { makeDialogue, perceivedGroupDialogue, timedAgentDialogue,groupTimedAgentDialogue } from "../plugins/dialogue-agent/index.ts";
import { actorSpeechEvidence,ACTOR_SPEECH_PROJECTOR } from "../plugins/evidence-dialogue/index.ts";
import { evidenceStore } from "../plugins/evidence/index.ts";
import type { EvidenceProjectorBinding } from "../sdk/services/evidence.ts";
import { TRANSCRIPT_CONTEXT_V1 } from "../sdk/services/dialogue-transcript.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import type { ContextSourceBinding } from "../sdk/services/context.ts";
import { settlementClock } from "../plugins/world-clock/index.ts";
import { speechDuration } from "../plugins/speech-duration/index.ts";

export function withDialogueWindow(module:typeof groupTimedAgentDialogue, lines:()=>number){
  if(module===groupTimedAgentDialogue || module===perceivedGroupDialogue)
    return makeDialogue(true,true,module===perceivedGroupDialogue,lines);
  return module;
}

/** Explicit cold composition; never migrate a pre-settlement save. */
export function settledWorld(base:WorldProfile,durations:Json,date="2025-04-08",secondOfDay=8*3600,estimator=speechDuration,charactersPerMinute=300):WorldProfile{
  const navigation=base.plugins.find(p=>p.module.id==="navigation"),dialogue=base.plugins.find(p=>p.module.id==="dialogue-agent");
  if(!navigation||!dialogue)throw Error("settled_profile_invalid");
  const characters=object(object(dialogue.config).characters),positions=Object.fromEntries(Object.entries(characters).map(([id,c])=>[id,object(c).location]));
  const plugins=base.plugins.filter(p=>p.module.id!=="day-clock"&&p.module.id!=="speech-duration").map(p=>p===navigation?{module:timedNavigation,config:{...object(navigation.config),durations,positions}}:p===dialogue?{module:timedAgentDialogue,config:dialogue.config}:p);
  return {id:`${base.id}-settled`,plugins:[{module:estimator,config:{charactersPerMinute}},{module:settlementClock,config:{date,secondOfDay}},...plugins]};
}

/** New cold composition: legacy pair events remain valid; new actor utterances get their own projector. */
export function groupSettledWorld(base:WorldProfile,durations:Json,date="2025-04-08",secondOfDay=8*3600,estimator=speechDuration,charactersPerMinute=300):WorldProfile{
  const settled=settledWorld(base,durations,date,secondOfDay,estimator,charactersPerMinute);
  const plugins:WorldProfile["plugins"][number][]=[];
  for(const p of settled.plugins){
    if(p.module.id==="dialogue-agent")plugins.push({...p,module:groupTimedAgentDialogue});
    else if(p.module.id==="evidence"){
      const settings=object(p.config),sources=[...(settings.sources as unknown as EvidenceProjectorBinding[]),{service:ACTOR_SPEECH_PROJECTOR,eventType:"talk.actor-spoke"}];
      plugins.push({module:actorSpeechEvidence,config:null},{module:evidenceStore(sources),config:{...settings,sources:sources.map(s=>({...s}))}});
    }else if(p.module.id==="context-builder"){
      const settings=object(p.config),sources=[...(settings.sources as unknown as ContextSourceBinding[]),{service:TRANSCRIPT_CONTEXT_V1,scope:"actor" as const}];
      plugins.push({module:contextBuilder(sources),config:{...settings,sources:sources.map(s=>({...s}))}});
    }else plugins.push(p);
  }
  return {id:`${settled.id}-group`,plugins};
}
