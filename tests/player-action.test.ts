import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "../src/host/boot.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { interpretedWorld } from "../src/worlds/interpreted-campus.ts";
import { createPlayerActionSession } from "../src/adapters/player-action.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { TYPED_DECISION_V1, type TypedDecisionRequest, type TypedDecisionResult, type TypedDecisionV1 } from "../src/sdk/services/typed-decision.ts";
import type { PluginModule } from "../src/sdk/index.ts";

function reply(r:TypedDecisionRequest, action:string, destination="none", companion="none", applies=1,speech=1):TypedDecisionResult{
  const choice=(name:string,selected:string)=>{const q=r.questions[name];assert.equal(q.type,"choice");return {type:"choice" as const,choice:selected,probabilities:Object.fromEntries(Object.keys(q.criteria).map(k=>[k,k===selected?1:0])),confidence:1};};
  return {model:"fixture",answers:{action:choice("action",action),applies:{type:"boolean",probability:applies},speech:{type:"boolean",probability:speech},destination:choice("destination",destination),companion:choice("companion",companion)}};
}
const profile=(f:(r:TypedDecisionRequest)=>unknown)=>interpretedWorld(agentCampus,{module:mockTypedDecision(f),config:null});
const candidate=(r:TypedDecisionRequest)=>reply(r,"move","d0");
function preview(result:Awaited<ReturnType<ReturnType<typeof createPlayerActionSession>["interpret"]>>){assert.equal(result.kind,"confirmation");return result.preview;}

test("player action: public context only, ordinary speech and simultaneous farewell/move, confirmation is one-use and immutable",async()=>{
  const h=await boot(profile(r=>{const state=r.state as {input:string;location:string;exits:string[];visibleCharacters:string[];recentDialogue:unknown[]};assert.equal(state.location,"教室");assert.deepEqual(state.exits,["图书馆"]);assert.ok(!JSON.stringify(state).includes("热心同桌"));return state.input==="你好"?reply(r,"none","none","none",0):candidate(r); }));
  try{const s=createPlayerActionSession(h);assert.deepEqual(await s.interpret("你好"),{kind:"dialogue",speech:"你好"});const p=preview(await s.interpret("明天见，我去图书馆了"));assert.deepEqual(p.action,{kind:"move",destination:"图书馆"});assert.equal(p.speech,"明天见，我去图书馆了");assert.deepEqual(h.history(),[]);if(p.action.kind==="move")p.action.destination="不存在";const confirmed=s.confirm(p.id);assert.deepEqual(confirmed.action,{kind:"move",destination:"图书馆"});assert.throws(()=>s.confirm(p.id),/player_confirmation_invalid/);assert.deepEqual(h.history(),[]);s.close();}finally{await h.close();}
});
test("player action: ambiguous/inconsistent answers clarify, unknown companion cannot be selected, wait uses explicit program duration",async()=>{
  const h=await boot(profile(r=>{const text=(r.state as {input:string}).input;if(text==="我们去那吧")return reply(r,"invite","unknown","c0");if(text==="邀请谁")return reply(r,"invite","d0","unknown");if(text==="假如去图书馆呢")return reply(r,"move","d0","none",0);if(text.includes("等"))return reply(r,"wait","none","none",1,0);return reply(r,"invite","d0","c0");}));
  try{const s=createPlayerActionSession(h);for(const t of ["我们去那吧","邀请谁","假如去图书馆呢","等一会儿","等10分钟还是20分钟"])assert.equal((await s.interpret(t)).kind,"clarify");const wait=preview(await s.interpret("等10分钟"));assert.deepEqual(wait.action,{kind:"wait",seconds:600});assert.equal(wait.speech,null);assert.deepEqual(s.cancel(wait.id),{speech:null});const invite=preview(await s.interpret("我们一起去图书馆吧"));assert.equal(invite.action.kind,"invite");assert.deepEqual(s.cancel(invite.id),{speech:"我们一起去图书馆吧"});assert.throws(()=>s.confirm(invite.id),/player_confirmation_invalid/);assert.deepEqual(h.history(),[]);}finally{await h.close();}
});
test("player action: expiry, replacement, revision changes, explicit commands and reopened confirmation invalid",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"player-action-")),path=join(dir,"save.sqlite"),p=profile(candidate);let oldId="";
  try{const h=await boot(p,path);try{const s=createPlayerActionSession(h);let now=100;t.mock.method(performance,"now",()=>now);const a=preview(await s.interpret("去图书馆"));now+=60000;assert.throws(()=>s.confirm(a.id),/expired/);const b=preview(await s.interpret("去图书馆"));const c=preview(await s.interpret("走吧"));assert.throws(()=>s.confirm(b.id),/invalid/);h.execute({id:"prior",type:"talk.say",payload:{character:"同桌",text:"你好"}});assert.throws(()=>s.confirm(c.id),/stale/);const next=preview(await s.interpret("去图书馆"));oldId=next.id;assert.deepEqual(s.explicit({kind:"move",destination:"图书馆"}).action,{kind:"move",destination:"图书馆"});assert.throws(()=>s.confirm(next.id),/invalid/);assert.throws(()=>s.explicit({kind:"move",destination:"不存在"}),/invalid/);assert.equal(h.history().length,1);oldId=preview(await s.interpret("去图书馆")).id;}finally{await h.close();}const reopened=await boot(p,path);try{assert.throws(()=>createPlayerActionSession(reopened).confirm(oldId),/invalid/);assert.equal(reopened.history().length,1);}finally{await reopened.close();}}finally{rmSync(dir,{recursive:true,force:true});}
});
test("player action: slow late judgement after world change or a newer input never creates a confirmation",async()=>{
  let finish!:(r:TypedDecisionResult)=>void;let req!:TypedDecisionRequest;
  const delayed:PluginModule={id:"typed-delayed",version:"1",inject:[],provides:[TYPED_DECISION_V1],apply(ctx){ctx.provide(TYPED_DECISION_V1,{evaluate(r){req=r;return new Promise(resolve=>{finish=resolve;});}} satisfies TypedDecisionV1);}};
  const h=await boot(interpretedWorld(agentCampus,{module:delayed,config:null}));try{const s=createPlayerActionSession(h);const slow=s.interpret("去图书馆");h.execute({id:"advance",type:"move.go",payload:{destination:"图书馆"}});finish(candidate(req));assert.deepEqual(await slow,{kind:"unavailable",reason:"stale_world"});const later=s.interpret("去教室");s.explicit({kind:"wait",seconds:30});finish(candidate(req));assert.deepEqual(await later,{kind:"unavailable",reason:"stale_input"});assert.equal(h.history().length,1);}finally{await h.close();}
});
test("player action: provider failure has no silent interpretation; old profile remains usable without provider",async()=>{
  const h=await boot(profile(()=>{throw Error("private");}));try{const s=createPlayerActionSession(h);assert.deepEqual(await s.interpret("去图书馆"),{kind:"unavailable",reason:"decision_failed"});assert.equal(s.explicit({kind:"move",destination:"图书馆"}).action.kind,"move");assert.deepEqual(h.history(),[]);}finally{await h.close();}
  const old=await boot(agentCampus);try{const s=createPlayerActionSession(old);assert.deepEqual(await s.interpret("去图书馆"),{kind:"unavailable",reason:"interpreter_unavailable"});assert.equal(s.explicit({kind:"move",destination:"图书馆"}).action.kind,"move");}finally{await old.close();}
});
