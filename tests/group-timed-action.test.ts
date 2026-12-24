import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {boot} from "../src/host/boot.ts";
import {evidenceCampus} from "../src/worlds/evidence-campus.ts";
import {dailyMemoryCampus} from "../src/worlds/daily-memory-campus.ts";
import {endMemoryDay} from "../src/adapters/daily-memory.ts";
import {DAILY_GENERATOR_V2,DAILY_MEMORY_V2,type DailyGeneratorV2,type DailyMemoryV2} from "../src/sdk/services/daily-memory.ts";
import {fauxProvider,fauxAssistantMessage} from "@earendil-works/pi-ai";
import {piDecision} from "../src/plugins/decision-pi/index.ts";
import {openPromptPresetsStore} from "../src/adapters/prompt-presets.ts";
import {withDialogueWindow,groupSettledWorld} from "../src/worlds/settled-campus.ts";
import {interpretedWorld} from "../src/worlds/interpreted-campus.ts";
import {createTimedActionSession} from "../src/adapters/timed-action.ts";
import {catchUpEvidence} from "../src/adapters/evidence.ts";
import {mockTypedDecision} from "../src/plugins/typed-decision-mock/index.ts";
import {DECISION_V1,type DecisionV1,type ActionChoice} from "../src/sdk/services/turn.ts";
import {DIALOGUE_TRANSCRIPT_V1,TRANSCRIPT_CONTEXT_V1,type DialogueTranscriptV1} from "../src/sdk/services/dialogue-transcript.ts";
import {EVIDENCE_V1,type EvidenceV1} from "../src/sdk/services/evidence.ts";
import {WORLD_CLOCK_V1,type WorldClockV1} from "../src/sdk/services/world-clock.ts";
import {TRAVEL_V1,type TravelV1} from "../src/sdk/services/timed-action.ts";
import type {ContextSourceV1} from "../src/sdk/services/context.ts";
import type {PluginModule} from "../src/sdk/index.ts";
import type {TypedDecisionResult} from "../src/sdk/services/typed-decision.ts";

const typed=mockTypedDecision(r=>{
  const state=r.state as {visibleCharacters:string[]};const choice=(n:string,c:string)=>{const q=r.questions[n];assert.equal(q.type,"choice");return {type:"choice" as const,choice:c,confidence:1,probabilities:Object.fromEntries(Object.keys(q.criteria).map(k=>[k,k===c?1:0]))};};
  return {model:"fixture",answers:{action:choice("action","invite"),applies:{type:"boolean",probability:1},speech:{type:"boolean",probability:0},destination:choice("destination","d0"),companion:choice("companion",`c${state.visibleCharacters.indexOf("同桌")}`)}} satisfies TypedDecisionResult;
});
function profile(decide:DecisionV1["decide"],second=28800){
  const module:PluginModule={id:"group-test-decision",version:"1",inject:[],provides:[DECISION_V1],apply(ctx){ctx.provide(DECISION_V1,{decide} satisfies DecisionV1);}};
  return groupSettledWorld(interpretedWorld(evidenceCampus({module,config:null}),{module:typed,config:null}),{"教室":{"图书馆":30},"图书馆":{"教室":40}},"2025-04-08",second);
}
const say=(text:string):ActionChoice=>({capability:"dialogue.speak.v1",args:{text}});
type Host=Awaited<ReturnType<typeof boot>>;
const transcript=(h:Host)=>h.service<DialogueTranscriptV1>(DIALOGUE_TRANSCRIPT_V1)!.utterances();
const clock=(h:Host)=>h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view();
const evidence=(h:Host)=>h.service<EvidenceV1>(EVIDENCE_V1)!;
test("group timed: one player utterance, independent responses, exact time, scoped L0 and SQLite reopen",async()=>{
  const seen:string[]=[],p=profile(async observation=>{seen.push(observation.self.id);assert.equal(observation.playerText,"你好你好你好");return say(observation.self.id==="同桌"?"你好你好":"早上好早上好");});
  const dir=mkdtempSync(join(tmpdir(),"group-timed-")),file=join(dir,"save.sqlite");try{
    const h=await boot(p,file);try{const s=createTimedActionSession(h),result=await s.speakGroup(["同桌","班长"],"你好你好你好");assert.deepEqual(seen,["同桌","班长"]);assert.deepEqual(result.receipt.events.map(e=>e.type),["talk.spoke","talk.actor-spoke","clock.advanced"]);assert.equal(clock(h).second,28804);assert.deepEqual(transcript(h).map(u=>u.speaker),[null,"同桌","班长"]);assert.equal(catchUpEvidence(h).processed,2);assert.equal(catchUpEvidence(h).processed,0);for(const actor of ["同桌","班长"]){const rows=evidence(h).read(actor);assert.equal(rows.length,3);assert.equal(rows.filter(r=>r.speaker.kind==="player").length,1);assert.equal(rows.at(-1)?.text,"早上好早上好");}assert.equal(evidence(h).read("管理员").length,0);const context=h.service<ContextSourceV1>(TRANSCRIPT_CONTEXT_V1)!;assert.match(context.read({scope:"actor",actorId:"同桌",location:"教室",visibleCharacterIds:["同桌","班长"],playerText:"新问题"})[0].text,/早上好早上好/);assert.equal(context.read({scope:"actor",actorId:"管理员",location:"教室",visibleCharacterIds:[],playerText:"新问题"}).length,0);s.close();}finally{await h.close();}
    const reopened=await boot(p,file);try{assert.equal(transcript(reopened).length,3);assert.equal(clock(reopened).second,28804);assert.equal(catchUpEvidence(reopened).processed,0);assert.equal(evidence(reopened).read("同桌").length,3);}finally{await reopened.close();}
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test("group timed: boundary, bad roster, and second NPC failure cannot commit first response",async()=>{
  let fail=false;const h=await boot(profile(async o=>{if(fail&&o.self.id==="班长")throw Error("fixture");return say("abcdefghij");},86398));try{const s=createTimedActionSession(h);await assert.rejects(s.speakGroup(["同桌","同桌"],"你好"),/group_invalid/);await assert.rejects(s.speakGroup(["同桌","管理员"],"你好"),/group_invalid/);await assert.rejects(s.speakGroup(["同桌","班长"],"你好"),/speech_boundary_exceeded/);fail=true;await assert.rejects(s.speakGroup(["同桌","班长"],"你好"),/timed_decision_failed/);assert.equal(h.history().length,0);assert.equal(transcript(h).length,0);assert.equal(clock(h).second,86398);s.close();}finally{await h.close();}
});
test("group timed: new input fences pending second NPC",async()=>{
  let resolve!:(v:ActionChoice)=>void,entered! :()=>void;const second=new Promise<void>(r=>entered=r);const h=await boot(profile(async o=>{if(o.self.id==="同桌")return say("好");entered();return await new Promise<ActionChoice>(r=>resolve=r);}));try{const s=createTimedActionSession(h),pending=s.speakGroup(["同桌","班长"],"你好");await second;await s.explicit({kind:"wait",seconds:1});resolve(say("好的"));await assert.rejects(pending,/stale/);assert.equal(transcript(h).length,0);assert.equal(clock(h).second,28801);s.close();}finally{await h.close();}
});
for(const accepted of [false,true])test(`nonspoken invitation: ${accepted?"accepted":"refused"}, only actual NPC speech counted`,async()=>{
  const h=await boot(profile(async(o,actions)=>{assert.equal(o.self.id,"同桌");assert.match(actions[0].description,/not spoken dialogue/);return {capability:accepted?"travel.accept.v1":"travel.refuse.v1",args:{text:"好的好的好"}};}));try{const s=createTimedActionSession(h),p=await s.interpret("邀请同桌一起去图书馆");assert.equal(p.kind,"confirmation");assert.equal(p.preview.speech,null);const done=await s.confirm(p.preview.id);assert.equal(done.invitation,accepted?"accepted":"refused");assert.equal(clock(h).second,28801);assert.equal(done.receipt.events[0].type,"talk.invited");assert.equal(done.receipt.events.some(e=>e.type==="talk.spoke"),false);assert.deepEqual(transcript(h).map(u=>u.speaker),["同桌"]);assert.deepEqual(h.service<DialogueTranscriptV1>(DIALOGUE_TRANSCRIPT_V1)!.invitations(),[{actor:"同桌",destination:"图书馆",location:"教室",audience:["同桌"]}]);assert.equal(catchUpEvidence(h).processed,1);assert.equal(evidence(h).read("同桌").length,1);assert.equal(evidence(h).read("同桌")[0].speaker.kind,"actor");assert.equal(!!h.service<TravelV1>(TRAVEL_V1)!.route(),accepted);if(!accepted){const c=h.service<ContextSourceV1>(TRANSCRIPT_CONTEXT_V1)!;const get=(actorId:string)=>JSON.parse(c.read({scope:"actor",actorId,location:"教室",visibleCharacterIds:["同桌","班长"],playerText:"新问题"})[0].text).recentNonspokenInvitations;assert.equal(get("同桌").length,1);assert.equal(get("班长").length,0);}assert.throws(()=>s.confirm(p.preview.id),/invalid/);s.close();}finally{await h.close();}
});
test("group timed: Pi faux independent choices and daily memory receive actual utterances only",async()=>{
  const faux=fauxProvider({provider:"group-faux",models:[{id:"fixture"}],tokensPerSecond:100000});
  faux.setResponses([context=>{assert.match(String(context.messages[0].content),/珍视真诚/);return fauxAssistantMessage(JSON.stringify(say("同桌回复")));},context=>{assert.match(String(context.messages[0].content),/公平比讨好/);return fauxAssistantMessage(JSON.stringify(say("班长回复")));}]);
  const generator:PluginModule={id:"group-daily-fixture",version:"1",inject:[],provides:[DAILY_GENERATOR_V2],apply(ctx){ctx.provide(DAILY_GENERATOR_V2,{fits:()=>true,async generate(brief){assert.equal(brief.evidence.length,3);assert.equal(brief.evidence.filter(e=>e.speaker.kind==="player").length,1);return {entries:brief.evidence.map(e=>({content:e.text,importance:0.5,emotions:[],cues:[],evidenceIds:[e.id]})),summary:"两位角色分别回应"};}} satisfies DailyGeneratorV2);}};
  const base=dailyMemoryCampus({module:piDecision({provider:faux.provider,mode:"offline"},true),config:{provider:faux.provider.id,model:"fixture",mode:"offline",timeoutMs:5000,maxTokens:1024}},{module:generator,config:null});
  const p=groupSettledWorld(interpretedWorld(base,{module:typed,config:null}),{"教室":{"图书馆":30},"图书馆":{"教室":40}});
  const h=await boot(p);try{const s=createTimedActionSession(h);await s.speakGroup(["同桌","班长"],"大家好");const ended=await endMemoryDay(h,"close-day");assert.deepEqual(ended.memory.failures,[]);assert.equal(ended.memory.recorded,2);const memory=h.service<DailyMemoryV2>(DAILY_MEMORY_V2)!;assert.deepEqual(memory.read("同桌")[0].entries.map(e=>e.content),["大家好","同桌回复","班长回复"]);assert.equal(memory.read("管理员").length,0);s.close();}finally{await h.close();}
});

test("preset window persists and changes live without deleting heard speech",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"dialogue-window-"));
  try {
    const store=openPromptPresetsStore(dir);
    for(const historyLines of [0,129,1.5,"2"])
      assert.throws(()=>store.applyLayout({mode:"messages",historyLines}));
    store.savePreset({name:"Window",layout:{mode:"messages",historyLines:2},apply:true});
    let n=openPromptPresetsStore(dir).view().active.historyLines!;
    assert.equal(n,2);
    const p=profile(async o=>say(o.self.id));
    const h=await boot({...p,plugins:p.plugins.map(x=>({...x,module:withDialogueWindow(x.module,()=>n)}))},join(dir,"test.sqlite"));
    try {
      const s=createTimedActionSession(h);
      const read=()=>JSON.parse(h.service<ContextSourceV1>(TRANSCRIPT_CONTEXT_V1)!.read({
        scope:"actor",actorId:"同桌",location:"教室",visibleCharacterIds:["同桌","班长"],playerText:"新问题"
      })[0].text).recentActualUtterances;
      await s.speakGroup(["同桌","班长"],"你好");
      assert.deepEqual(read().map((x:{text:string})=>x.text),["同桌","班长"]);
      n=1;
      assert.equal(read()[0].text,"班长");
      n=32;
      for(let i=0;i<5;i++) await s.speakGroup(["同桌","班长"],"继续"+i);
      assert.equal(read().length,18);
      s.close();
    }finally{await h.close()}
  }finally{rmSync(dir,{recursive:true,force:true})}
});
