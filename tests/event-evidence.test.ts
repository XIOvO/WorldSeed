import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {boot} from "../src/host/boot.ts";
import {evidenceCampus} from "../src/worlds/evidence-campus.ts";
import {groupSettledWorld} from "../src/worlds/settled-campus.ts";
import {eventEvidenceWorld} from "../src/worlds/event-evidence-campus.ts";
import {interpretedWorld} from "../src/worlds/interpreted-campus.ts";
import {createTimedActionSession} from "../src/adapters/timed-action.ts";
import {catchUpEvidence} from "../src/adapters/evidence.ts";
import {mockTypedDecision} from "../src/plugins/typed-decision-mock/index.ts";
import {DOMAIN_REGISTRY,domainRegistry,object,type Json,type PluginModule,type WorldProfile} from "../src/sdk/index.ts";
import {EVIDENCE_V1,type EvidenceV1} from "../src/sdk/services/evidence.ts";
import {EVIDENCE_V2,type EventEvidenceV2,type EventMetadataProjectorV1} from "../src/sdk/services/evidence-events.ts";
import {DECISION_V1,type DecisionV1} from "../src/sdk/services/turn.ts";
import type {TypedDecisionResult} from "../src/sdk/services/typed-decision.ts";
import {recordedMetadata,RECORDED_METADATA_V1} from "../src/plugins/evidence/recorded-metadata.ts";
import {dailyMemoryCampus} from "../src/worlds/daily-memory-campus.ts";
import {endMemoryDay} from "../src/adapters/daily-memory.ts";
import {DAILY_GENERATOR_V2,DAILY_MEMORY_V2,type DailyGeneratorV2,type DailyMemoryV2} from "../src/sdk/services/daily-memory.ts";
const decision:PluginModule={id:"event-fixture-decision",version:"1",inject:[],provides:[DECISION_V1],apply(ctx){ctx.provide(DECISION_V1,{async decide(o,actions){return {capability:actions.find(a=>a.id==="travel.accept.v1")?.id??"dialogue.speak.v1",args:{text:o.self.id==="同桌"?"同桌回复":"班长回复"}};}} satisfies DecisionV1);}};
const typed=mockTypedDecision(r=>{const st=r.state as {visibleCharacters:string[]},choice=(n:string,c:string)=>{const q=r.questions[n];assert.equal(q.type,"choice");return {type:"choice" as const,choice:c,confidence:1,probabilities:Object.fromEntries(Object.keys(q.criteria).map(k=>[k,k===c?1:0]))};};return {model:"fixture",answers:{action:choice("action","invite"),applies:{type:"boolean",probability:1},speech:{type:"boolean",probability:0},destination:choice("destination","d0"),companion:choice("companion",`c${st.visibleCharacters.indexOf("同桌")}`)}} satisfies TypedDecisionResult;});
function base(second=28800){return groupSettledWorld(interpretedWorld(evidenceCampus({module:decision,config:null}),{module:typed,config:null}),{"教室":{"图书馆":30},"图书馆":{"教室":40}},"2025-04-08",second);}
type Host=Awaited<ReturnType<typeof boot>>;
const archive=(h:Host)=>h.service<EventEvidenceV2>(EVIDENCE_V2)!;
const legacy=(h:Host)=>h.service<EvidenceV1>(EVIDENCE_V1)!;
test("generic L0: raw dialogue/invitation/movement events saved once, historical timestamp and exact scope, reopen",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"event-evidence-")),path=join(dir,"world.sqlite"),p=eventEvidenceWorld(base(86390));let count=0;
  try{const h=await boot(p,path);try{const s=createTimedActionSession(h);await s.speakGroup(["同桌","班长"],"大家好");const pending=await s.interpret("邀请同桌一起去图书馆");assert.equal(pending.kind,"confirmation");await s.confirm(pending.preview.id);await s.continueTravel();const sources=h.history().filter(e=>archive(h).supports(e.type));count=sources.length;assert.equal(catchUpEvidence(h).processed,count);assert.equal(catchUpEvidence(h).processed,0);const rows=archive(h).read("同桌"),other=archive(h).read("班长");assert.deepEqual(rows.map(x=>x.sourceType),["talk.spoke","talk.actor-spoke","talk.invited","talk.actor-spoke","talk.invitation-answered","move.departed","move.arrived"]);assert.equal(rows[0].time?.time,"23:59:50");assert.equal(rows.at(-1)?.time?.date,"2025-04-09");assert.equal(rows.at(-1)?.location,"图书馆");assert.equal(other.some(r=>r.sourceType==="talk.invited"||r.sourceType.startsWith("move.")),false);assert.equal(archive(h).read("管理员").length,0);for(const row of rows){assert.deepEqual(row.payload,sources.find(e=>e.sequence===row.sourceSequence)!.payload);assert.equal(row.id,String(row.sourceSequence));}assert.equal(h.history().filter(e=>e.type==="evidence.event-delivered").length,count);assert.equal(legacy(h).read("同桌").filter(r=>r.speaker.kind==="player").length,1);assert.equal(legacy(h).read("同桌").length,4);assert.equal(legacy(h).supports("talk.invited"),false);s.close();}finally{await h.close();}
    const h2=await boot(p,path);try{assert.equal(catchUpEvidence(h2).processed,0);assert.equal(archive(h2).read("同桌").length,count);assert.equal(archive(h2).read("同桌")[0].time?.time,"23:59:50");}finally{await h2.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});
const CUSTOM="world.evidence-metadata.fixture.v1";
function fixture(fail:()=>boolean):{world:WorldProfile;extra:Parameters<typeof eventEvidenceWorld>[1]}{
  const domain:PluginModule={id:"fixture-gift",version:"1",inject:[DOMAIN_REGISTRY],provides:[],apply(ctx){const d=domainRegistry(ctx).register({namespace:"gift",initial:null,commands:{"gift.give":(_s,p)=>[{type:"gift.given",payload:p}]},reducers:{"gift.given":(_s,p)=>p}});ctx.effect(()=>d.dispose);}};
  const metadata:PluginModule={id:"fixture-gift-metadata",version:"1",inject:[],provides:[CUSTOM],apply(ctx){ctx.provide(CUSTOM,{project(e){const p=object(e.payload);assert.equal(e.type,"gift.given");return {location:"教室",participants:[{kind:"player"},{kind:"actor",actorId:String(p.recipient)}],audience:fail()?[String(p.recipient),String(p.recipient)]:[String(p.recipient)]};}} satisfies EventMetadataProjectorV1);}};
  const b=base();return {world:{...b,plugins:[...b.plugins,{module:domain,config:null}]},extra:[{module:{module:metadata,config:null},bindings:[{eventType:"gift.given",service:CUSTOM}]}]};
}
test("generic L0: novel domain attaches by metadata only; failure preserves cursor and can retry; optional omission and missing dependency",async()=>{
  let fail=true;const {world,extra}=fixture(()=>fail),profile=eventEvidenceWorld(world,extra),h=await boot(profile);try{const payload={item:{id:"book",count:1},recipient:"同桌",condition:{returned:false}};h.execute({id:"gift-1",type:"gift.give",payload});const blocked=catchUpEvidence(h);assert.equal(blocked.failure?.reason,"evidence_delivery_failed");assert.equal(archive(h).cursor(),0);assert.equal(archive(h).read("同桌").length,0);assert.equal(h.history().length,1);fail=false;assert.equal(catchUpEvidence(h).processed,1);const record=archive(h).read("同桌")[0];assert.deepEqual(record.payload,payload);assert.equal(record.sourceType,"gift.given");assert.equal(record.time?.second,28800);assert.equal(archive(h).read("班长").length,0);assert.equal(legacy(h).read("同桌").length,0);assert.equal(catchUpEvidence(h).processed,0);}finally{await h.close();}
  const omitted=await boot(eventEvidenceWorld(world));try{omitted.execute({id:"gift-2",type:"gift.give",payload:{recipient:"同桌"}});assert.equal(catchUpEvidence(omitted).processed,0);assert.equal(archive(omitted).supports("gift.given"),false);}finally{await omitted.close();}
  await assert.rejects(boot({...profile,plugins:profile.plugins.filter(p=>p.module.id!=="fixture-gift-metadata")}),/plugin_dependency_missing/);
});
test("generic L0: solo movement archived once but not exposed to NPC, clock replay mismatch fails closed",async()=>{
  const p=eventEvidenceWorld(base()),h=await boot(p);try{const s=createTimedActionSession(h);await s.explicit({kind:"move",destination:"图书馆"});await s.continueTravel();assert.equal(catchUpEvidence(h).processed,2);assert.equal(archive(h).read("同桌").length,0);assert.equal(archive(h).read("管理员").length,0);assert.equal(h.history().filter(e=>e.type==="evidence.event-delivered").length,2);s.close();}finally{await h.close();}
  const bad={...p,plugins:p.plugins.map(x=>x.module.id==="event-time"?{...x,config:{date:"2025-04-09",secondOfDay:28800}}:x)};const h2=await boot(bad);try{const s=createTimedActionSession(h2);await s.speak("同桌","你好");assert.equal(catchUpEvidence(h2).failure?.reason,"event_time_history_invalid");assert.equal(archive(h2).cursor(),0);s.close();}finally{await h2.close();}
});
test("generic L0: no speech compatibility plugins required to archive objective events",async()=>{
  const p=eventEvidenceWorld(base()),h=await boot({...p,id:p.id+"-raw",plugins:p.plugins.filter(x=>!["evidence-legacy-view","evidence-dialogue","evidence-actor-speech"].includes(x.module.id))});try{assert.equal(h.service(EVIDENCE_V1),undefined);const s=createTimedActionSession(h);await s.speak("同桌","你好");assert.equal(catchUpEvidence(h).processed,1);assert.equal(archive(h).read("同桌")[0].sourceType,"talk.spoke");s.close();}finally{await h.close();}
});
test("generic L0: directly emitted standardized metadata needs no domain-specific projector",async()=>{
  const {world}=fixture(()=>false),p=eventEvidenceWorld(world,[{module:{module:recordedMetadata,config:null},bindings:[{eventType:"gift.given",service:RECORDED_METADATA_V1}]}]);
  const h=await boot(p);try{const payload:Json={item:"notebook",recipient:"同桌",metadata:{location:"教室",participants:[{kind:"player"},{kind:"actor",actorId:"同桌"}],audience:["同桌","班长"]}};h.execute({id:"direct-metadata",type:"gift.give",payload});assert.equal(catchUpEvidence(h).processed,1);const a=archive(h).read("同桌")[0],b=archive(h).read("班长")[0];assert.deepEqual(a,b);assert.deepEqual(a.payload,payload);assert.equal(h.history().filter(e=>e.type==="evidence.event-delivered").length,1);assert.equal(legacy(h).read("同桌").length,0);}finally{await h.close();}
});
test("generic L0: old daily memory consumes speech-only compatibility view without fake action quotes",async()=>{
  const generator:PluginModule={id:"event-daily-fixture",version:"1",inject:[],provides:[DAILY_GENERATOR_V2],apply(ctx){ctx.provide(DAILY_GENERATOR_V2,{fits:()=>true,async generate(brief){assert.equal(brief.evidence.length,1);assert.equal(brief.evidence[0].speaker.kind,"actor");return {entries:brief.evidence.map(e=>({content:e.text,importance:0.5,emotions:[],cues:[],evidenceIds:[e.id]})),summary:"实际回应"};}} satisfies DailyGeneratorV2);}};
  const p=eventEvidenceWorld(groupSettledWorld(interpretedWorld(dailyMemoryCampus({module:decision,config:null},{module:generator,config:null}),{module:typed,config:null}),{"教室":{"图书馆":30},"图书馆":{"教室":40}}));
  const h=await boot(p);try{const s=createTimedActionSession(h),pending=await s.interpret("邀请同桌一起去图书馆");assert.equal(pending.kind,"confirmation");await s.confirm(pending.preview.id);await s.continueTravel();const ended=await endMemoryDay(h,"end");assert.deepEqual(ended.memory.failures,[]);assert.equal(ended.memory.recorded,2);assert.equal(archive(h).read("同桌").some(r=>r.sourceType==="talk.invited"),true);const memory=h.service<DailyMemoryV2>(DAILY_MEMORY_V2)!;assert.deepEqual(memory.read("同桌")[0].entries.map(e=>e.content),["同桌回复"]);s.close();}finally{await h.close();}
});
