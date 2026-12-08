import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fauxProvider,fauxAssistantMessage} from "@earendil-works/pi-ai";
import {boot} from "../src/host/boot.ts";
import {agentCampus} from "../src/worlds/agent-campus.ts";
import {evidenceCampus} from "../src/worlds/evidence-campus.ts";
import {settledWorld} from "../src/worlds/settled-campus.ts";
import {interpretedWorld} from "../src/worlds/interpreted-campus.ts";
import {createTimedActionSession} from "../src/adapters/timed-action.ts";
import {runTurn} from "../src/adapters/turn.ts";
import {catchUpEvidence} from "../src/adapters/evidence.ts";
import {ruleInvitationDecision} from "../src/plugins/decision-v1-adapter/index.ts";
import {mockTypedDecision} from "../src/plugins/typed-decision-mock/index.ts";
import {piDecision} from "../src/plugins/decision-pi/index.ts";
import {DIALOGUE_V1,type DialogueV1} from "../src/sdk/services/dialogue.ts";
import {LOCATION_V1,type LocationV1} from "../src/sdk/services/location.ts";
import {TRAVEL_V1,type TravelV1} from "../src/sdk/services/timed-action.ts";
import {WORLD_CLOCK_V1,SPEECH_DURATION_V1,type WorldClockV1,type SpeechDurationV1} from "../src/sdk/services/world-clock.ts";
import {DECISION_V1,TURN_V1,type TurnV1,type DecisionV1,type ActionChoice} from "../src/sdk/services/turn.ts";
import {EVIDENCE_V1,type EvidenceV1} from "../src/sdk/services/evidence.ts";
import type {TypedDecisionRequest,TypedDecisionResult} from "../src/sdk/services/typed-decision.ts";
import type {PluginModule,WorldProfile} from "../src/sdk/index.ts";

const durations={"教室":{"图书馆":30},"图书馆":{"教室":40}};
function interpret(r:TypedDecisionRequest):TypedDecisionResult{
  const state=r.state as {input:string;visibleCharacters:string[]};
  const invite=state.input.includes("一起"),move=state.input.includes("去图书馆"),wait=state.input.includes("等");
  const action=invite?"invite":move?"move":wait?"wait":"none",companion=invite?`c${state.visibleCharacters.indexOf("同桌")}`:"none";
  const choice=(n:string,c:string)=>{const q=r.questions[n];assert.equal(q.type,"choice");return {type:"choice" as const,choice:c,probabilities:Object.fromEntries(Object.keys(q.criteria).map(k=>[k,k===c?1:0])),confidence:1};};
  return {model:"fixture",answers:{action:choice("action",action),applies:{type:"boolean",probability:action==="none"?0:1},speech:{type:"boolean",probability:wait?0:1},destination:choice("destination",invite||move?"d0":"none"),companion:choice("companion",companion)}};
}
const typed={module:mockTypedDecision(interpret),config:null};
function rule(accepted:boolean):WorldProfile{return {...agentCampus,plugins:agentCampus.plugins.map(p=>p.module.id==="decision-v1-adapter"?{module:ruleInvitationDecision,config:{"同桌":{accepted,text:accepted?"好呀！":"不了，我还有事。"}}}:p)};}
const profile=(base:WorldProfile=rule(true),second=28800,estimator?:PluginModule)=>settledWorld(interpretedWorld(base,typed),durations,"2025-04-08",second,estimator);
type Host=Awaited<ReturnType<typeof boot>>;
const clock=(h:Host)=>h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view();
const loc=(h:Host)=>h.service<LocationV1>(LOCATION_V1)!.current();
const visible=(h:Host)=>h.service<DialogueV1>(DIALOGUE_V1)!.available();
const route=(h:Host)=>h.service<TravelV1>(TRAVEL_V1)!.route();
const session=(h:Host)=>createTimedActionSession(h);
async function approval(s:ReturnType<typeof session>,text:string){const p=await s.interpret(text);assert.equal(p.kind,"confirmation");return p.preview.id;}

test("timed action: refusal commits actual speech and time but leaves player and NPC at origin; independent move is a new authorization",async()=>{
  const h=await boot(profile(rule(false)));try{const s=session(h);assert.throws(()=>session(h),/session_exists/);const legacy=await runTurn(h,h.service<TurnV1>(TURN_V1)!,{id:"legacy",actors:["同桌"],text:"你好"});assert.equal(legacy.failure?.reason,"action_unavailable");const id=await approval(s,"一起去图书馆吧");assert.equal(h.history().length,0);const refusal=await s.confirm(id);assert.equal(refusal.invitation,"refused");assert.deepEqual(refusal.receipt.events.map(e=>e.type),["talk.spoke","talk.invitation-answered","clock.advanced"]);assert.equal(loc(h),"教室");assert.equal(route(h),null);assert.equal(clock(h).activity,null);assert.ok(clock(h).second>28800);assert.deepEqual(visible(h),["同桌","班长"]);assert.throws(()=>s.confirm(id),/invalid/);
    await s.speak("同桌","那明天见");const start=await s.explicit({kind:"move",destination:"图书馆"});assert.deepEqual(start.receipt.events.map(e=>e.type),["clock.activity-started","move.departed"]);assert.deepEqual(visible(h),[]);const done=await s.continueTravel();assert.equal(done.travelEnded,true);assert.equal(loc(h),"图书馆");assert.deepEqual(visible(h),["管理员"]);assert.equal(clock(h).activity,null);s.close();
  }finally{await h.close();}
});
test("timed action: accepted itinerary, elapsed speech during travel, exact arrival and persisted companion position on SQLite restart",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"timed-action-")),path=join(dir,"save.sqlite"),p=profile();let end=0,startId="";
  try{const h=await boot(p,path);try{const s=session(h);startId=await approval(s,"一起去图书馆吧");const result=await s.confirm(startId);assert.equal(result.invitation,"accepted");assert.deepEqual(result.receipt.events.map(e=>e.type),["talk.spoke","talk.invitation-answered","clock.advanced","clock.activity-started","move.departed"]);assert.match(loc(h),/^travel:/);assert.deepEqual(visible(h),["同桌"]);end=route(h)!.endSecond;const before=clock(h).second;assert.equal(end-before,30);await s.speak("同桌","你好");assert.ok(clock(h).second>before&&clock(h).second<end);await assert.rejects(s.speak("班长","你好"),/recipient/);assert.throws(()=>h.execute({id:"bypass",type:"clock.advance",payload:{seconds:100}}),/clock_invalid/);s.close();}finally{await h.close();}
    const opened=await boot(p,path);try{const s=session(opened);assert.equal(route(opened)!.endSecond,end);assert.deepEqual(visible(opened),["同桌"]);assert.throws(()=>s.confirm(startId),/invalid/);const done=await s.explicit({kind:"wait",seconds:100});assert.equal(done.travelEnded,true);assert.equal(clock(opened).second,end);assert.equal(loc(opened),"图书馆");assert.deepEqual(visible(opened),["同桌","管理员"]);assert.equal(done.receipt.events.filter(e=>e.type==="move.arrived").length,1);s.close();}finally{await opened.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test("timed action: actual Pi faux with CIF invitation choice, talk evidence audience and exact midnight ordering",async()=>{
  const faux=fauxProvider({provider:"timed-faux",models:[{id:"fixture"}],tokensPerSecond:100000});
  faux.setResponses([context=>{const m=context.messages[0];assert.equal(m.role,"user");assert.match(String(m.content),/珍视真诚/);assert.match(String(m.content),/travel\.accept\.v1/);assert.match(String(m.content),/travel\.refuse\.v1/);return fauxAssistantMessage(JSON.stringify({capability:"travel.accept.v1",args:{text:"好"}}));},fauxAssistantMessage(JSON.stringify({capability:"dialogue.speak.v1",args:{text:"再见"}}))]);
  const p=profile(evidenceCampus({module:piDecision({provider:faux.provider,mode:"offline"},true),config:{provider:faux.provider.id,model:"fixture",mode:"offline",timeoutMs:5000,maxTokens:1024}}),86400-33);
  const h=await boot(p);try{const s=session(h);await s.confirm(await approval(s,"一起去图书馆吧"));const end=route(h)!.endSecond;assert.equal(end,86400-33+2+30);const left=end-clock(h).second;await s.explicit({kind:"wait",seconds:left-1});const count=h.history().length;await assert.rejects(s.speak("同桌","非常非常长的一句话"),/speech_boundary_exceeded/);assert.equal(h.history().length,count);const done=await s.explicit({kind:"wait",seconds:2});assert.equal(done.travelEnded,true);assert.equal(clock(h).second,end); // 8 effective characters -> 2 seconds at 300/min
    if(clock(h).second<86400)await s.explicit({kind:"wait",seconds:86400-clock(h).second});assert.equal(clock(h).day,2);const history=h.history();assert.equal(history.filter(e=>e.type==="talk.spoke").length,1);assert.equal(history.filter(e=>e.type==="clock.day-ended").length,1);const sync=catchUpEvidence(h);assert.equal(sync.failure,undefined);assert.equal(sync.processed,1);const evidence=h.service<EvidenceV1>(EVIDENCE_V1)!;assert.equal(evidence.read("同桌").length,2);assert.equal(evidence.read("班长").length,2);assert.equal(evidence.read("管理员").length,0);s.close();
  }finally{await h.close();}
});
test("timed action: midnight or activity speech overshoot writes nothing; exact fit ends activity after dialogue",async()=>{
  const constant:PluginModule={id:"fixed-speech",version:"1",inject:[],provides:[SPEECH_DURATION_V1],apply(ctx){ctx.provide(SPEECH_DURATION_V1,{seconds:()=>5} satisfies SpeechDurationV1);}};
  const h=await boot(profile(rule(true),86395,constant));try{const s=session(h);h.execute({id:"class",type:"clock.start-activity",payload:{id:"lesson",label:"课间",seconds:5}});const exact=await s.speak("同桌","你好");assert.deepEqual(exact.receipt.events.map(e=>e.type),["talk.spoke","clock.day-ended","clock.activity-ended"]);assert.equal(clock(h).day,2);assert.equal(clock(h).activity,null);h.execute({id:"short",type:"clock.start-activity",payload:{id:"short",label:"课间",seconds:4}});const count=h.history().length;await assert.rejects(s.speak("同桌","你好"),/speech_boundary_exceeded/);assert.equal(h.history().length,count);assert.equal(clock(h).second,86400);s.close();}finally{await h.close();}
});
test("timed action: exact in-transit dialogue ends travel in the same group; cancel retains speech without authorizing movement",async()=>{
  const constant:PluginModule={id:"fixed-speech",version:"1",inject:[],provides:[SPEECH_DURATION_V1],apply(ctx){ctx.provide(SPEECH_DURATION_V1,{seconds:()=>5} satisfies SpeechDurationV1);}};
  const h=await boot(profile(rule(true),28800,constant));try{const s=session(h);const preview=await approval(s,"一起去图书馆吧");assert.deepEqual(s.cancel(preview),{speech:"一起去图书馆吧"});assert.equal(h.history().length,0);assert.throws(()=>s.confirm(preview),/invalid/);await s.confirm(await approval(s,"一起去图书馆吧"));const end=route(h)!.endSecond;await s.explicit({kind:"wait",seconds:25});const arrival=await s.speak("同桌","到了呢");assert.equal(arrival.travelEnded,true);assert.deepEqual(arrival.receipt.events.map(e=>e.type),["talk.spoke","clock.advanced","clock.activity-ended","move.arrived"]);assert.equal(clock(h).second,end);assert.equal(loc(h),"图书馆");s.close();}finally{await h.close();}
});
test("timed action: group clock owner failure rolls back already applied speech and no movement",async()=>{
  let calls=0;const fault:PluginModule={id:"fault-speech",version:"1",inject:[],provides:[SPEECH_DURATION_V1],apply(ctx){ctx.provide(SPEECH_DURATION_V1,{seconds:()=>++calls===1?1:1000} satisfies SpeechDurationV1);}};
  const h=await boot(profile(rule(true),86390,fault));try{const s=session(h);await assert.rejects(s.confirm(await approval(s,"一起去图书馆吧")),/speech_boundary_exceeded/);assert.equal(h.history().length,0);assert.equal(h.service<DialogueV1>(DIALOGUE_V1)!.history().length,0);assert.equal(clock(h).second,86390);assert.equal(route(h),null);s.close();}finally{await h.close();}
});
test("timed action: inconsistent replacement estimator cannot advance clock beyond the adapter's arrival decision",async()=>{
  let vary=false,calls=0;const estimator:PluginModule={id:"replaceable-speech",version:"2",inject:[],provides:[SPEECH_DURATION_V1],apply(ctx){ctx.provide(SPEECH_DURATION_V1,{seconds:()=>vary?(++calls===1?1:5):1} satisfies SpeechDurationV1);}};
  const h=await boot(profile(rule(true),28800,estimator));try{const s=session(h);await s.confirm(await approval(s,"一起去图书馆吧"));await s.explicit({kind:"wait",seconds:25});const old=clock(h).second,count=h.history().length;vary=true;await assert.rejects(s.speak("同桌","你好"),/speech_duration_mismatch/);assert.equal(clock(h).second,old);assert.equal(h.history().length,count);assert.ok(route(h));s.close();}finally{await h.close();}
});
test("timed action: newer input and changed world invalidate late model candidates; duplicate confirmation does not cancel legitimate pending result",async()=>{
  let resolve!:(v:ActionChoice)=>void;const delayed:PluginModule={id:"delayed-decision",version:"1",inject:[],provides:[DECISION_V1],apply(ctx){ctx.provide(DECISION_V1,{decide(){return new Promise<ActionChoice>(r=>{resolve=r;});}} satisfies DecisionV1);}};
  const p=profile({...agentCampus,plugins:agentCampus.plugins.map(x=>x.module.id==="decision-v1-adapter"?{module:delayed,config:null}:x)});const h=await boot(p);try{const s=session(h);let id=await approval(s,"一起去图书馆吧"),pending=s.confirm(id);assert.throws(()=>s.confirm(id),/invalid/);await s.explicit({kind:"wait",seconds:2});resolve({capability:"travel.accept.v1",args:{text:"好"}});await assert.rejects(pending,/stale/);assert.equal(route(h),null);assert.equal(h.history().filter(e=>e.type==="talk.spoke").length,0);
    id=await approval(s,"一起去图书馆吧");pending=s.confirm(id);h.execute({id:"other-clock",type:"clock.advance",payload:{seconds:1}});resolve({capability:"travel.accept.v1",args:{text:"好"}});await assert.rejects(pending,/stale/);assert.equal(route(h),null);
    id=await approval(s,"一起去图书馆吧");pending=s.confirm(id);assert.throws(()=>s.confirm(id),/invalid/);resolve({capability:"travel.refuse.v1",args:{text:"不了"}});assert.equal((await pending).invitation,"refused");assert.equal(loc(h),"教室");s.close();}finally{await h.close();}
});
