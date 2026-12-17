import { CHARACTER_STATE_CHANGED } from "../sdk/services/character-state.ts";
import {randomUUID} from "node:crypto";
import type {Command,Event,Json,Receipt} from "../sdk/index.ts";
import type {AtomicGroupPort} from "../sdk/services/atomic-group.ts";
import type {TurnCommitPort} from "../sdk/services/turn.ts";
import {PLAYER_ACTION_INTERPRETER_V2,PLAYER_CAPABILITY_CATALOG_V1,validateDeclaredAction,type PlayerActionInterpreterV2,type PlayerCapabilityCatalogV1,type DeclaredPlayerAction,type DeclaredInterpretation,type PlayerActionPlan,type PlayerCapabilityV1,type ActionPlanStep,type CapabilityInput} from "../sdk/services/player-capability.ts";
import {planActivityDuration} from "./activity-clock.ts";
interface Host extends AtomicGroupPort,TurnCommitPort{history():Event[];service<T>(name:string):T|undefined;execute(c:Command):Receipt;}
type Preview={id:string;action:DeclaredPlayerAction;speech:string|null;input:string};
type Pending={preview:Preview;revision:number;expires:number};
type Interpretation=Exclude<DeclaredInterpretation,{kind:"candidate"}>|{kind:"confirmation";preview:Preview};
const activeHosts=new WeakSet<Host>();
const nonnegative=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
function validatePlan(p:PlayerActionPlan,provider:PlayerCapabilityV1){
  if(!p||!Array.isArray(p.before)||!Array.isArray(p.after)||p.before.length+p.after.length>14||!nonnegative(p.seconds)||!nonnegative(p.minimumSeconds)||p.minimumSeconds>p.seconds||p.maxConcurrentSeconds!==undefined&&!nonnegative(p.maxConcurrentSeconds)||p.start===undefined)throw Error("player_plan_invalid");
  for(const x of [...p.before,...p.after]){const s=x?.step;if(!s||typeof s.type!=="string"||! /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(s.type)||!provider.namespaces.includes(s.type.split(".")[0])||s.type.startsWith("clock.")||!["sync","prepared"].includes(s.mode)||!Object.hasOwn(x,"candidate")||(s.mode==="sync"&&x.candidate!==null))throw Error("player_plan_invalid");}
  return structuredClone(p);
}
/** Generic application session: confirmation and atomic commit only, no domain switch. */
type ActivateActors = (actors: readonly string[], revision: number, signal: AbortSignal) => Promise<number>;
export function createDeclaredActionSession(host:Host, activate?: ActivateActors){
  const catalog=host.service<PlayerCapabilityCatalogV1>(PLAYER_CAPABILITY_CATALOG_V1),interpreter=host.service<PlayerActionInterpreterV2>(PLAYER_ACTION_INTERPRETER_V2);if(!catalog||!interpreter)throw Error("player_capability_dependencies_missing");
  if(activeHosts.has(host))throw Error("player_action_session_exists");activeHosts.add(host);
  let pending:Pending|undefined,active:AbortController|undefined,generation=0,closed=false;
  const revision=()=>host.history().at(-1)?.sequence??0;
  const invalidate=()=>{pending=undefined;active?.abort();generation++;};
  function begin(signal?:AbortSignal){if(closed)throw Error("player_action_session_closed");invalidate();const c=new AbortController();active=c;return {seq:generation,signal:AbortSignal.any([c.signal,AbortSignal.timeout(60_000),...(signal?[signal]:[])])};}
  const fence=(rev:number,r:ReturnType<typeof begin>)=>{if(closed||r.seq!==generation||r.signal.aborted||revision()!==rev)throw Error("player_action_stale");};
  function resolve(a:DeclaredPlayerAction){const d=catalog!.list().find(d=>d.id===a.id),p=catalog!.resolve(a.id);if(!d||!p||!validateDeclaredAction(a,d)||!p.validate(structuredClone(a)))throw Error("player_action_invalid");return {d,p};}
  const spokenAction=()=>{const d=catalog!.list().find(d=>d.speechOnly);if(!d)throw Error("player_speech_unavailable");return {id:d.id,args:{}};};
  async function settle(action:DeclaredPlayerAction,input:string,speech:string|null,recipients:readonly string[],id:string,rev:number,r:ReturnType<typeof begin>){
    fence(rev,r);if(!Array.isArray(recipients)||recipients.length>8||new Set(recipients).size!==recipients.length||recipients.some(x=>typeof x!=="string"||!x.trim()||x.length>160))throw Error("dialogue_recipient_invalid");
    const {d,p}=resolve(action);if(speech!==null&&(speech!==input||d.speech==="forbid"))throw Error("player_speech_invalid");
    const request:CapabilityInput={action:structuredClone(action),input,speech:d.speech==="separate"?null:speech,recipients:[...recipients],requestId:id};
    const separateSpeech = speech !== null && d.speech === "separate" ? spokenAction() : undefined;
    const speechPlan = separateSpeech && { provider: resolve(separateSpeech).p, input: { ...request, action: separateSpeech, speech } };
    if (activate) {
      const actors = [
        ...(speechPlan?.provider.participants?.(speechPlan.input) ?? []),
        ...(p.participants?.(request) ?? []),
      ];
      if (actors.length) {
        rev = await activate(actors, rev, r.signal);
        fence(rev, r);
      }
    }
    let spoken: PlayerActionPlan | undefined;
    if (speechPlan) {
      spoken = validatePlan(await speechPlan.provider.plan(speechPlan.input, r.signal), speechPlan.provider);
      fence(rev, r);
      if (spoken.start !== null) throw Error("player_plan_invalid");
    }
    const planned=validatePlan(await p.plan(request,r.signal),p);fence(rev,r);resolve(action);
    if(spoken&&planned.maxConcurrentSeconds!==undefined&&spoken.seconds>planned.maxConcurrentSeconds)throw Error("speech_boundary_exceeded");
    const seconds=Math.max(planned.seconds,spoken?.seconds??0),minimum=Math.max(planned.minimumSeconds,spoken?.minimumSeconds??0),steps:ActionPlanStep[]=[...(spoken?.before??[]),...planned.before];
    if(seconds||planned.start!==null){const timing=planActivityDuration(host,seconds,minimum,planned.start);steps.push(...timing.steps.map(step=>({step,candidate:null})));}
    steps.push(...(spoken?.after??[]),...planned.after);if(!steps.length||steps.length>16||new Set(steps.map(x=>x.step.type.split(".")[0])).size!==steps.length)throw Error("player_plan_invalid");
    fence(rev,r);let receipt:Receipt;
    if(steps.length===1){const x=steps[0],c={id,type:x.step.type,payload:x.step.payload};if(x.step.mode==="sync")receipt=host.execute(c);else{const t=host.prepare(c,r.signal);if(t.kind==="committed")receipt=t.receipt;else try{if(t.ticket.revision!==rev)throw Error("player_action_stale");receipt=host.executePrepared(t.ticket,x.candidate);}finally{host.cancelPrepared(t.ticket);}}}
    else{const t=host.prepareGroup({id,steps:steps.map(x=>x.step)},r.signal);if(t.kind==="committed")receipt=t.receipt;else try{if(t.ticket.revision!==rev)throw Error("player_action_stale");receipt=host.executeGroup(t.ticket,steps.map(x=>x.candidate));}finally{host.cancelGroup(t.ticket);}}
    // The internal log retains private changes for recovery. The action view only exposes event metadata.
    if (receipt.events.some(e => e.type === CHARACTER_STATE_CHANGED)) {
      receipt = { ...receipt, events: receipt.events.map(e => e.type === CHARACTER_STATE_CHANGED ? { ...e, payload: {} } : e) };
    }
    return {receipt,...(planned.result===undefined?{}:{result:planned.result})};
  }
  return {
    list(){if(closed)throw Error("player_action_session_closed");return catalog.list();},
    async interpret(input:string,signal?:AbortSignal):Promise<Interpretation>{const r=begin(signal),rev=revision();if(typeof input!=="string"||!input.trim()||input.length>4000)return {kind:"clarify",reason:"invalid_input"};
      try{const result=await interpreter.interpret(input,r.signal);fence(rev,r);if(result.kind!=="candidate")return result.kind==="dialogue"&&result.speech!==input?{kind:"clarify",reason:"invalid_speech"}:result;resolve(result.action);if(result.speech!==null&&result.speech!==input)return {kind:"clarify",reason:"invalid_speech"};const preview={id:randomUUID(),action:structuredClone(result.action),speech:result.speech,input};pending={preview,revision:rev,expires:performance.now()+60_000};return {kind:"confirmation",preview:structuredClone(preview)};}catch{return {kind:"unavailable",reason:r.signal.aborted||r.seq!==generation||revision()!==rev?"stale_input":"decision_failed"};}},
    confirm(id:string,recipients:readonly string[]=[],signal?:AbortSignal){const p=pending;if(!p||p.preview.id!==id)throw Error("player_confirmation_invalid");pending=undefined;if(performance.now()>=p.expires||revision()!==p.revision)throw Error("player_confirmation_stale");const r=begin(signal);return settle(p.preview.action,p.preview.input,p.preview.speech,recipients,id,p.revision,r);},
    cancel(id:string){const p=pending;if(!p||p.preview.id!==id)throw Error("player_confirmation_invalid");invalidate();if(performance.now()>=p.expires||revision()!==p.revision)throw Error("player_confirmation_stale");return {speech:p.preview.speech};},
    explicit(action:DeclaredPlayerAction,signal?:AbortSignal){const r=begin(signal);if(resolve(action).d.speechOnly)throw Error("player_action_invalid");return settle(structuredClone(action),"",null,[],randomUUID(),revision(),r);},
    speak(text:string,recipients:readonly string[],signal?:AbortSignal){const r=begin(signal);if(typeof text!=="string"||!text.trim()||text.length>4000)throw Error("dialogue_invalid");return settle(spokenAction(),text,text,recipients,randomUUID(),revision(),r);},
    close(){if(closed)return;invalidate();closed=true;activeHosts.delete(host);},
  };
}
