import { randomUUID } from "node:crypto";
import type { Command, Event, Json, Receipt } from "../sdk/index.ts";
import type { AtomicGroupPort, GroupStep } from "../sdk/services/atomic-group.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../sdk/services/dialogue.ts";
import type { ConfirmedPlayerAction, PlayerAction } from "../sdk/services/player-action.ts";
import { TRAVEL_V1, type TravelV1 } from "../sdk/services/timed-action.ts";
import { TURN_V1, validateChoice, type ActionDescriptor, type TurnV1 } from "../sdk/services/turn.ts";
import { SPEECH_DURATION_V1, WORLD_CLOCK_V1, type SpeechDurationV1, type WorldClockV1 } from "../sdk/services/world-clock.ts";
import { createPlayerActionSession } from "./player-action.ts";
import { DIALOGUE_TRANSCRIPT_V1,type DialogueTranscriptV1 } from "../sdk/services/dialogue-transcript.ts";
import {ACTIVITY_CLOCK_V1,type ActivityClockV1} from "../sdk/services/activity-clock.ts";
import {TRAVEL_ACTIVITY_V1,type TravelActivityV1} from "../sdk/services/travel-activity.ts";
import {planActivityDuration} from "./activity-clock.ts";
import type {TurnCommitPort} from "../sdk/services/turn.ts";

interface TimedHost extends AtomicGroupPort,TurnCommitPort { history():Event[];service<T>(name:string):T|undefined;execute(command:Command):Receipt; }
export interface TimedActionResult {receipt:Receipt;invitation?:"accepted"|"refused";travelEnded:boolean;}
/** Structured reminder; no unspoken text is committed when this is raised. */
export class SpeechBoundaryError extends Error {
  readonly remainingSeconds:number;readonly activityLabel:string|null;
  constructor(remainingSeconds:number,activityLabel:string|null){super("speech_boundary_exceeded");this.remainingSeconds=remainingSeconds;this.activityLabel=activityLabel;}
}
const SPEAK:ActionDescriptor={id:"dialogue.speak.v1",description:"Speak aloud to the current scene",fields:[{name:"text",description:"Spoken reply",maxLength:2000}]};
const activeSessions=new WeakSet<TimedHost>();

/** Owns the B2 interpreter privately. No public method accepts a ConfirmedPlayerAction object. */
export function createTimedActionSession(host:TimedHost){
  const service=<T>(name:string)=>{const s=host.service<T>(name);if(!s)throw Error("timed_action_dependency_missing");return s;};
  const travel=service<TravelV1>(TRAVEL_V1),clock=service<WorldClockV1>(WORLD_CLOCK_V1),dialogue=service<DialogueV1>(DIALOGUE_V1),turn=service<TurnV1>(TURN_V1),speech=service<SpeechDurationV1>(SPEECH_DURATION_V1);
  const generic=host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1),travelActivity=generic?service<TravelActivityV1>(TRAVEL_ACTIVITY_V1):undefined;
  if(activeSessions.has(host))throw Error("timed_action_session_exists");activeSessions.add(host);
  let interpreter=createPlayerActionSession(host),generation=0,active:AbortController|undefined,closed=false;
  const revision=()=>host.history().at(-1)?.sequence??0;
  function begin(signal?:AbortSignal){if(closed)throw Error("timed_action_session_closed");active?.abort();const controller=new AbortController();active=controller;const seq=++generation;return {seq,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(60_000),...(signal?[signal]:[])])};}
  function reset(){interpreter.close();interpreter=createPlayerActionSession(host);}
  const fence=(expected:number,seq:number,signal:AbortSignal)=>{if(closed||signal.aborted||seq!==generation||revision()!==expected)throw Error("timed_action_stale");};
  const group=host.service<DialogueTranscriptV1>(DIALOGUE_TRANSCRIPT_V1);
  async function settle(plan:{revision:number;action:PlayerAction|null;speech:string|null;input?:string},id:string,actor:string|readonly string[]|undefined,run:ReturnType<typeof begin>):Promise<TimedActionResult>{
    const {action,speech:words}=plan,{seq,signal}=run;fence(plan.revision,seq,signal);
    const now=clock.view(),route=travel.route();
    if(route&&(now.activity?.id!==route.id||now.activity.endSecond!==route.endSecond))throw Error("travel_clock_mismatch");
    if(action&&(action.kind==="move"||action.kind==="invite")&&now.activity)throw Error("activity_in_progress");
    if(action?.kind==="invite"&&!words&&!group)throw Error("invitation_requires_spoken_input");
    const destination=action?.kind==="move"||action?.kind==="invite"?action.destination:null;
    const duration=destination===null?0:travel.duration(destination);
    const steps:GroupStep[]=[],candidates:Json[]=[];
    const push=(step:GroupStep,candidate:Json=null)=>{steps.push(step);candidates.push(candidate);};
    let invitation:TimedActionResult["invitation"],utterances:string[]=[];
    if(Array.isArray(actor)){
      if(!group||action?.kind==="invite"||words===null||actor.length<2||actor.length>8||new Set(actor).size!==actor.length||actor.some(a=>typeof a!=="string"||!dialogue.available().includes(a)))throw Error("dialogue_group_invalid");
      const actors=[...actor],replies:string[]=[];
      for(const recipient of actors){
        fence(plan.revision,seq,signal);const observation=turn.observe(recipient,words);if(observation.self.id!==recipient)throw Error("observation_actor_mismatch");
        try{replies.push(validateChoice(await turn.decide(observation,[SPEAK],signal),[SPEAK]).args.text);}catch{fence(plan.revision,seq,signal);throw Error("timed_decision_failed");}
        fence(plan.revision,seq,signal);
      }
      utterances=[words,...replies];push({type:"talk.exchange",mode:"prepared",payload:{actors,text:words}},{replies});
    }else if(words!==null||action?.kind==="invite"){
      const visible=dialogue.available(),recipient=action?.kind==="invite"?action.companion:actor??(visible.length===1?visible[0]:undefined);
      if(typeof recipient!=="string"||!visible.includes(recipient)||(action?.kind==="invite"&&actor!==undefined&&actor!==recipient))throw Error("dialogue_recipient_required");
      const observation=turn.observe(recipient,words??plan.input??"Player invites you to travel together (non-spoken action).");if(observation.self.id!==recipient)throw Error("observation_actor_mismatch");
      const mode=words===null?" The current player input describes an action, not spoken dialogue; do not claim the player spoke.":"";
      const descriptors:ActionDescriptor[]=action?.kind==="invite"?[{id:"travel.accept.v1",description:`Independently accept the invitation to accompany the player to ${action.destination}; do not accept merely because asked.${mode}`,fields:SPEAK.fields},{id:"travel.refuse.v1",description:`Independently decline the invitation to ${action.destination}; express the character's own response.${mode}`,fields:SPEAK.fields}]:[SPEAK];
      let choice;
      try{choice=validateChoice(await turn.decide(observation,descriptors,signal),descriptors);}
      catch{fence(plan.revision,seq,signal);throw Error("timed_decision_failed");}
      fence(plan.revision,seq,signal);
      utterances=words===null?[choice.args.text]:[words,choice.args.text];
      if(action?.kind==="invite"){
        invitation=choice.capability==="travel.accept.v1"?"accepted":"refused";
        push({type:words===null?"talk.invitation-action":"talk.invitation",mode:"prepared",payload:{actor:recipient,text:words,destination:action.destination}},{text:choice.args.text,accepted:invitation==="accepted"});
      }else push({type:"talk.respond",mode:"prepared",payload:{actor:recipient,text:words}},{text:choice.args.text});
    }
    const estimated=utterances.length?speech.seconds(utterances):0;if(!Number.isSafeInteger(estimated)||estimated<0)throw Error("speech_duration_invalid");
    const spoken=utterances.length?Math.max(1,estimated):0;
    const remaining=now.activity?now.activity.endSecond-now.second:Infinity;
    const limit=Math.min(remaining,(Math.floor(now.second/86400)+1)*86400-now.second,action?.kind==="wait"?action.seconds:Infinity);
    if(!Number.isSafeInteger(spoken)||spoken<0||spoken>limit)throw new SpeechBoundaryError(limit,now.activity?.label??null);
    const depart=destination!==null&&invitation!=="refused";
    const travelId=generic?id:`travel-${id}`;
    const seconds=action?.kind==="wait"?action.seconds:0;
    const advance=Math.min(Math.max(seconds,spoken),remaining);
    const finish=!!route&&now.second+advance===route.endSecond;
    if(generic){const start=depart?travelActivity!.start(travelId,destination!):null;if(start&&(start.id!==travelId||start.seconds!==duration||start.completionService===null))throw Error("travel_clock_mismatch");const timed=planActivityDuration(host,Math.max(seconds,spoken),spoken,start);for(const step of timed.steps)push(step);}
    else push({type:"clock.settle",mode:"sync",payload:{seconds,utterances,spokenSeconds:spoken,start:depart?{id:travelId,label:`Travel to ${destination}`,seconds:duration}:null}});
    if(depart)push({type:"move.depart",mode:"sync",payload:{id:travelId,destination,companion:action?.kind==="invite"?action.companion:null}});
    if(finish&&!generic)push({type:"move.finish",mode:"sync",payload:{id:route!.id}});
    fence(plan.revision,seq,signal);
    let receipt:Receipt;
    if(steps.length===1){const command={id,type:steps[0].type,payload:steps[0].payload};if(steps[0].mode==="sync")receipt=host.execute(command);else{const prepared=host.prepare(command,signal);if(prepared.kind==="committed")receipt=prepared.receipt;else try{if(prepared.ticket.revision!==plan.revision)throw Error("timed_action_stale");receipt=host.executePrepared(prepared.ticket,candidates[0]);}finally{host.cancelPrepared(prepared.ticket);}}}
    else{
      const prepared=host.prepareGroup({id,steps},signal);
      if(prepared.kind==="committed")receipt=prepared.receipt;
      else {try{if(prepared.ticket.revision!==plan.revision)throw Error("timed_action_stale");receipt=host.executeGroup(prepared.ticket,candidates);}finally{host.cancelGroup(prepared.ticket);}}
    }
    return {receipt,...(invitation?{invitation}:{}),travelEnded:finish};
  }
  return {
    interpret(input:string,signal?:AbortSignal){const run=begin(signal);return interpreter.interpret(input,run.signal);},
    confirm(id:string,actor?:string|readonly string[],signal?:AbortSignal){const plan:ConfirmedPlayerAction=interpreter.confirm(id);const run=begin(signal);return settle(plan,id,actor,run);},
    cancel(id:string){const result=interpreter.cancel(id);begin();return result;},
    explicit(action:Extract<PlayerAction,{kind:"move"|"wait"}>,signal?:AbortSignal){const run=begin(signal);return settle(interpreter.explicit(action),randomUUID(),undefined,run);},
    continueTravel(signal?:AbortSignal){const run=begin(signal),r=travel.route();if(!r)throw Error("travel_not_active");return settle(interpreter.explicit({kind:"wait",seconds:r.endSecond-clock.view().second}),randomUUID(),undefined,run);},
    speak(actor:string,text:string,signal?:AbortSignal){const run=begin(signal);reset();if(typeof text!=="string"||!text.trim()||text.length>4000)throw Error("dialogue_invalid");return settle({revision:revision(),action:null,speech:text},randomUUID(),actor,run);},
    speakGroup(actors:readonly string[],text:string,signal?:AbortSignal){const run=begin(signal);reset();if(typeof text!=="string"||!text.trim()||text.length>4000||!Array.isArray(actors))throw Error("dialogue_invalid");return settle({revision:revision(),action:null,speech:text},randomUUID(),[...actors],run);},
    close(){if(closed)return;closed=true;active?.abort();interpreter.close();activeSessions.delete(host);},
  };
}
