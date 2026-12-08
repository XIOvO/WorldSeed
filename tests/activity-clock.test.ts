import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {boot} from "../src/host/boot.ts";
import {activityClock} from "../src/plugins/world-clock/index.ts";
import {activityClockWorld} from "../src/worlds/activity-clock-campus.ts";
import {groupSettledWorld} from "../src/worlds/settled-campus.ts";
import {evidenceCampus} from "../src/worlds/evidence-campus.ts";
import {eventEvidenceWorld} from "../src/worlds/event-evidence-campus.ts";
import {interpretedWorld} from "../src/worlds/interpreted-campus.ts";
import {mockTypedDecision} from "../src/plugins/typed-decision-mock/index.ts";
import {createTimedActionSession} from "../src/adapters/timed-action.ts";
import {planActivityDuration} from "../src/adapters/activity-clock.ts";
import {catchUpEvidence} from "../src/adapters/evidence.ts";
import {ACTIVITY_CLOCK_V1,DURATION_SETTLE,type ActivityClockV1,type ActivityCompletionV1} from "../src/sdk/services/activity-clock.ts";
import {WORLD_CLOCK_V1,SPEECH_DURATION_V1,type WorldClockV1,type SpeechDurationV1} from "../src/sdk/services/world-clock.ts";
import {EVIDENCE_V2,type EventEvidenceV2} from "../src/sdk/services/evidence-events.ts";
import {DECISION_V1,type DecisionV1} from "../src/sdk/services/turn.ts";
import {TRAVEL_V1,type TravelV1} from "../src/sdk/services/timed-action.ts";
import {DOMAIN_REGISTRY,domainRegistry,object,type PluginModule,type WorldProfile} from "../src/sdk/index.ts";
import type {GroupStep} from "../src/sdk/services/atomic-group.ts";
import type {TypedDecisionResult} from "../src/sdk/services/typed-decision.ts";
import {boundedCognitionCampus} from "../src/worlds/identity-campus.ts";
import {eventConsumerWorld} from "../src/worlds/event-consumer-campus.ts";
import {DAILY_GENERATOR_V3,COGNITION_REVIEW_V4,IDENTITY_AUDIT_V3,DAILY_MEMORY_V3,COGNITION_CHECK_V4,type EventDailyGenerator,type EventCognitionReview,type EventIdentityAuditor,type EventDailyMemory,type EventCognitionCheck} from "../src/sdk/services/event-consumers.ts";
import {endCognitionDay} from "../src/adapters/cognition.ts";

type Host=Awaited<ReturnType<typeof boot>>;
const time=(h:Host)=>h.service<ActivityClockV1>(ACTIVITY_CLOCK_V1)!.view();
const compatibility=(h:Host)=>h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view();
function commit(h:Host,id:string,steps:GroupStep[]){
  if(steps.length===1){const c={id,type:steps[0].type,payload:steps[0].payload};if(steps[0].mode==="sync")return h.execute(c);const p=h.prepare(c);if(p.kind==="committed")return p.receipt;try{return h.executePrepared(p.ticket,null);}finally{h.cancelPrepared(p.ticket);}}
  const p=h.prepareGroup({id,steps});if(p.kind==="committed")return p.receipt;try{return h.executeGroup(p.ticket,steps.map(()=>null));}finally{h.cancelGroup(p.ticket);}
}
const bare:WorldProfile={id:"activity-clock-only",plugins:[{module:activityClock,config:{date:"2025-04-08",secondOfDay:86395}}]};
test("generic clock: no speech plugin, opaque IDs, exact midnight, minimum duration and stale plan",async()=>{
  const h=await boot(bare);try{assert.equal(h.service(SPEECH_DURATION_V1),undefined);h.execute({id:"standalone",type:"clock.start-activity",payload:{id:"travel-just-a-label",label:"普通活动",seconds:10}});assert.equal(time(h).activity?.completionService,null);assert.deepEqual(compatibility(h).activity,{id:"travel-just-a-label",label:"普通活动",endSecond:86405});const pending=planActivityDuration(h,4,4);assert.throws(()=>planActivityDuration(h,20,11),/boundary/);const old=commit(h,"partial",pending.steps);assert.equal(old.events.at(-1)?.type,"clock.advanced");assert.equal(time(h).second,86399);assert.throws(()=>commit(h,"stale",pending.steps),/clock_invalid/);const exact=commit(h,"end",planActivityDuration(h,20).steps);assert.deepEqual(exact.events.map(e=>e.type),["clock.day-ended","clock.advanced","clock.activity-ended"]);assert.equal(time(h).second,86405);assert.equal(time(h).date,"2025-04-09");assert.equal(object(exact.events.at(-1)!.payload).unconsumedSeconds,14);assert.equal(time(h).activity,null);assert.throws(()=>h.execute({id:"raw",type:DURATION_SETTLE,payload:null}));assert.throws(()=>planActivityDuration(h,0,0,{id:"other",label:"未知",seconds:5,completionService:"world.activity-completion.missing.v1"}),/activity_completion_missing/);}finally{await h.close();}
});
const decision:PluginModule={id:"activity-test-decision",version:"1",inject:[],provides:[DECISION_V1],apply(ctx){ctx.provide(DECISION_V1,{async decide(_o,actions){return {capability:actions.find(a=>a.id==="travel.accept.v1")?.id??"dialogue.speak.v1",args:{text:"好的"}};}} satisfies DecisionV1);}};
const estimator:PluginModule={id:"activity-test-estimator",version:"1",inject:[],provides:[SPEECH_DURATION_V1],apply(ctx){ctx.provide(SPEECH_DURATION_V1,{seconds:()=>2} satisfies SpeechDurationV1);}};
const typed=mockTypedDecision(r=>{const st=r.state as {visibleCharacters:string[]},choice=(n:string,c:string)=>{const q=r.questions[n];assert.equal(q.type,"choice");return {type:"choice" as const,choice:c,confidence:1,probabilities:Object.fromEntries(Object.keys(q.criteria).map(k=>[k,k===c?1:0]))};};return {model:"fixture",answers:{action:choice("action","invite"),applies:{type:"boolean",probability:1},speech:{type:"boolean",probability:0},destination:choice("destination","d0"),companion:choice("companion",`c${st.visibleCharacters.indexOf("同桌")}`)}} satisfies TypedDecisionResult;});
function profile(second=28800){const b=groupSettledWorld(interpretedWorld(evidenceCampus({module:decision,config:null}),{module:typed,config:null}),{"教室":{"图书馆":30},"图书馆":{"教室":40}},"2025-04-08",second,estimator);return activityClockWorld(eventEvidenceWorld(b));}
const WORK="world.activity-completion.practice.v1";
function work(fail:()=>boolean):PluginModule{return {id:"practice-fixture",version:"1",inject:[DOMAIN_REGISTRY,ACTIVITY_CLOCK_V1],provides:[WORK],apply(ctx){const clock=ctx.get(ACTIVITY_CLOCK_V1) as ActivityClockV1;const domain=domainRegistry(ctx).register({namespace:"practice",initial:null,commands:{"practice.start":(_s,p)=>{const a=clock.view().activity;if(!a||a.completionService!==WORK||a.id!==object(p).id)throw Error("practice_clock_invalid");return [{type:"practice.started",payload:{id:a.id,endSecond:a.endSecond}}];},"practice.finish":(s,p)=>{const a=object(s),now=clock.view();if(fail()||a.id!==object(p).id||now.activity||now.second!==a.endSecond)throw Error("practice_completion_failed");return [{type:"practice.finished",payload:p}];}},reducers:{"practice.started":(_s,p)=>p,"practice.finished":()=>null}});ctx.effect(()=>domain.dispose);ctx.provide(WORK,{namespace:"practice",finish(a){const s=object(domain.read());if(s.id!==a.id||s.endSecond!==a.endSecond)throw Error("practice_clock_invalid");return {type:"practice.finish",payload:{id:a.id}};}} satisfies ActivityCompletionV1);}};}
test("generic clock: unrelated domain starts and finishes via generic planner; timed dialogue and wait without edits",async()=>{
  const base=profile(),p={...base,plugins:[...base.plugins,{module:work(()=>false),config:null}]},h=await boot(p);try{const start={id:"exercise-1",label:"练习",seconds:5,completionService:WORK};commit(h,"begin",[...planActivityDuration(h,0,0,start).steps,{type:"practice.start",mode:"sync",payload:{id:start.id}}]);assert.equal(time(h).activity?.completionService,WORK);assert.throws(()=>h.execute({id:"bypass",type:"clock.advance",payload:{seconds:5}}),/clock_invalid/);const s=createTimedActionSession(h);const partial=await s.speak("同桌","你好");assert.equal(time(h).second,28802);assert.equal(partial.travelEnded,false);const completed=await s.explicit({kind:"wait",seconds:20});assert.deepEqual(completed.receipt.events.map(e=>e.type),["clock.advanced","clock.activity-ended","practice.finished"]);assert.equal(time(h).second,28805);assert.equal(time(h).activity,null);s.close();}finally{await h.close();}
});
test("generic clock: unrelated completion fails atomically, retry and SQLite reopen preserve control policy",async()=>{
  let fail=true;const b=profile(),p={...b,plugins:[...b.plugins,{module:work(()=>fail),config:null}]},dir=mkdtempSync(join(tmpdir(),"clock-generic-")),path=join(dir,"save.sqlite");try{const h=await boot(p,path);try{const start={id:"opaque",label:"练习",seconds:2,completionService:WORK};commit(h,"start",[...planActivityDuration(h,0,0,start).steps,{type:"practice.start",mode:"sync",payload:{id:start.id}}]);const before=h.history();const s=createTimedActionSession(h);await assert.rejects(s.speak("同桌","你好"),/practice_completion_failed/);assert.deepEqual(h.history(),before);assert.equal(time(h).second,28800);assert.equal(time(h).activity?.id,"opaque");s.close();}finally{await h.close();}const reopened=await boot(p,path);try{assert.equal(time(reopened).activity?.completionService,WORK);fail=false;const s=createTimedActionSession(reopened);const r=await s.speak("同桌","你好");assert.deepEqual(r.receipt.events.map(e=>e.type),["talk.spoke","clock.advanced","clock.activity-ended","practice.finished"]);assert.equal(time(reopened).second,28802);assert.equal(time(reopened).activity,null);s.close();}finally{await reopened.close();}}finally{rmSync(dir,{recursive:true,force:true});}
});
test("generic clock: navigation domain supplies opaque activity and handles atomic arrival, L0 day timestamps unchanged",async()=>{
  const h=await boot(profile(86390));try{const s=createTimedActionSession(h),pending=await s.interpret("邀请同桌一起去图书馆");assert.equal(pending.kind,"confirmation");const result=await s.confirm(pending.preview.id);assert.equal(result.invitation,"accepted");const a=time(h).activity!;assert.ok(!a.id.startsWith("travel-"));assert.equal(a.endSecond,86422);assert.ok(a.completionService);assert.equal(h.service<TravelV1>(TRAVEL_V1)!.route()?.id,a.id);await s.speak("同桌","你好");assert.equal(time(h).second,86394);const done=await s.continueTravel();assert.equal(done.travelEnded,true);assert.equal(time(h).second,86422);assert.deepEqual(done.receipt.events.map(e=>e.type),["clock.day-ended","clock.advanced","clock.activity-ended","move.arrived"]);assert.equal(catchUpEvidence(h).failure,undefined);const rows=h.service<EventEvidenceV2>(EVIDENCE_V2)!.read("同桌");assert.equal(rows.find(r=>r.sourceType==="move.departed")?.time?.date,"2025-04-08");assert.equal(rows.find(r=>r.sourceType==="move.arrived")?.time?.date,"2025-04-09");s.close();}finally{await h.close();}
});
test("generic clock: full event memory and cognition pipeline consumes unchanged day boundary",async()=>{
  const bind=<T>(id:string,service:string,value:T)=>({module:{id,version:"1",inject:[],provides:[service],apply(ctx:Parameters<PluginModule["apply"]>[0]){ctx.provide(service,value);}},config:null});
  const generator=bind("generic-clock-memory",DAILY_GENERATOR_V3,{fits:()=>true,async generate(b){return {entries:b.evidence.map(e=>({content:e.sourceType,importance:0.5,cues:[],emotions:[],evidenceIds:[e.id]})),summary:"实际经历"};}} satisfies EventDailyGenerator);
  const reviewer=bind("generic-clock-review",COGNITION_REVIEW_V4,{async assess(){return {l2:{impacts:[],knowledge:[]},identityImpacts:[]};},async revise(){return[];},async proposeIdentityBatch(){return[];}} satisfies EventCognitionReview);
  const auditor=bind("generic-clock-audit",IDENTITY_AUDIT_V3,{async auditBatch(){throw Error("not_eligible");}} satisfies EventIdentityAuditor);
  const b=boundedCognitionCampus({module:decision,config:null},generator,reviewer,auditor),timed=groupSettledWorld(b,{"教室":{"图书馆":30},"图书馆":{"教室":40}},"2025-04-08",28800,estimator),p=activityClockWorld(eventConsumerWorld(eventEvidenceWorld(timed),generator,reviewer,auditor));
  const h=await boot(p);try{const s=createTimedActionSession(h);await s.speak("同桌","你好");const done=await endCognitionDay(h,"close-day");assert.deepEqual(done.memory.failures,[]);assert.deepEqual(done.cognition.failures,[]);assert.equal(time(h).day,2);assert.equal(h.service<EventDailyMemory>(DAILY_MEMORY_V3)!.read("同桌")[0].entries[0].content,"talk.spoke");assert.equal(h.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.nextDay("同桌"),2);s.close();}finally{await h.close();}
});
