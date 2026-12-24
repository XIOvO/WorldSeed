import test from "node:test";
import assert from "node:assert/strict";
import {configuredModels} from "../src/adapters/model-config.ts";
import {createTrace} from "../src/adapters/debug-panel.ts";
import {splitTurns} from "../src/plugins/decision-pi/hybrid.ts";
import {boot} from "../src/host/boot.ts";
import {CONTEXT_V1} from "../src/sdk/services/context.ts";
import {DECISION_V1,type DecisionV1} from "../src/sdk/services/turn.ts";
import type {Message} from "../src/adapters/prompt-layout.ts";

function setup(){
  const bodies:any[]=[],trace=createTrace();
  const access=configuredModels({providers:{local:{baseUrl:"http://localhost:8080/v1"}},
    models:{demo:{provider:"local",model:"demo",contextWindow:8192,topP:0.75}},defaultModel:"demo"},
    ()=>"mock",req=>!req.messages?.some(m=>m.content==="deny"),async(_,init)=>{
      const body=JSON.parse(String(init?.body));
      bodies.push(body);
      const content=JSON.stringify(body.messages).includes("<reply>")?"<reply><dialogue>好。</dialogue></reply>":'{"ok":true}';
      const chunks=[{choices:[{index:0,delta:{role:"assistant",content},finish_reason:"stop"}]},
        {choices:[],usage:{prompt_tokens:80,completion_tokens:8,prompt_tokens_details:{cached_tokens:20}}}];
      return new Response(chunks.map(x=>"data: "+JSON.stringify(x)+"\n\n").join("")+"data: [DONE]\n\n",
        {headers:{"Content-Type":"text/event-stream"}});
    },{observe:trace.observe});
  return {access,bodies,trace};
}
test("messages: exact roles, parallel isolation, grants, diagnostic redaction and usage",async()=>{
  const {access,bodies,trace}=setup();
  const a:Message[]=[{role:"system",content:"one"},{role:"developer",content:"two"},
    {role:"assistant",content:"three"},{role:"user",content:"sk-private"}];
  await Promise.all([access.completeMessages("character",a),access.completeMessages("opening",[{role:"user",content:"other"}])]);
  const body=bodies.find(b=>b.messages.length===4);
  assert.deepEqual(body.messages,a);
  assert.equal(body.top_p,0.75);
  assert.deepEqual(bodies.find(b=>b!==body).messages,[{role:"user",content:"other"}]);
  assert.doesNotMatch(JSON.stringify(trace.list()),/sk-private/);
  assert.equal(trace.list()[0].usage?.cacheRead,20);
  assert.ok(trace.list()[0].messages![0].tokens>0);
  await assert.rejects(access.completeMessages("opening",[{role:"user",content:"deny"}]));
  await assert.rejects(access.completeMessages("opening",[]));
  assert.equal(bodies.length,2);
});
test("messages: runtime task config, order, switches, replacement and legacy fallback",async()=>{
  const {access,bodies}=setup();
  const run=()=>access.openingDraft("contract","payload",new AbortController().signal);
  await run();
  const original=bodies[0].messages;
  access.setPromptLayout({mode:"messages",instructions:[
    {id:"b",priority:0,content:"B"},{id:"a",priority:4,content:"A {{task}}"},
    {id:"c",task:"character",content:"{{char}}"},{id:"d",enabled:false,content:"off"}]});
  await run();
  assert.deepEqual(bodies[1].messages.map((m:Message)=>m.content),["A opening","B","contract","payload"]);
  assert.throws(()=>access.setPromptLayout({mode:"messages",instructions:[{id:"a",content:"{{secrets}}"}]}));
  access.setPromptLayout({mode:"legacy"});
  await run();
  assert.deepEqual(bodies[2].messages,original);
});
const speak={id:"dialogue.speak.v1",description:"Speak",fields:[{name:"text",description:"speech",maxLength:20}]};
const obs={self:{id:"A",profile:""},scene:{location:"教室",visibleCharacterIds:["A","B"]},
  playerText:"现在呢",recentPublicDialogue:[{player:"昨天",character:"A",reply:"再见"}]};
const row={source:"world.context-source.transcript.v1",audience:{kind:"actor",actorId:"A"},
  text:JSON.stringify({recentActualUtterances:[{speaker:null,text:"昨天"},{speaker:"A",text:"再见"},{speaker:"B",text:"明天"}],
    recentNonspokenInvitations:[{destination:"北门"}]})};
const context=(r:unknown)=>[{format:"world.context.v1"},r,{observation:obs,actions:[speak]}].map(x=>JSON.stringify(x)).join("\n");
test("messages: character uses ranked transcript once and preserves hybrid parsing",async t=>{
  const {access,bodies}=setup(),trace=createTrace();
  access.setPromptLayout({mode:"messages",instructions:[{id:"act",task:"character",content:"{{char}}在{{location}}"}]});
  const host=await boot({id:"prompt-demo",plugins:[
    {module:{id:"context",version:"1",inject:[],provides:[CONTEXT_V1],apply(ctx){
      ctx.provide(CONTEXT_V1,{build:()=>({prompt:context(row)})});
    }},config:null},access.character({protocol:"hybrid",observe:trace.observe})]});
  t.after(()=>host.close());
  await host.service<DecisionV1>(DECISION_V1)!.decide(obs,[speak]);
  const msgs=bodies[0].messages;
  assert.equal(msgs[0].content,"A在教室");
  assert.deepEqual(msgs.slice(2,5).map((m:Message)=>m.role),["user","assistant","user"]);
  assert.equal(msgs[3].content,"再见");
  assert.match(msgs.at(-1).content,/回复必须使用 <reply>/);
  assert.match(msgs.at(-1).content,/北门/);
  assert.match(msgs.at(-1).content,/现在呢/);
  assert.equal(JSON.stringify(msgs).split("昨天").length,2);
  assert.deepEqual(trace.list()[0].messages!.map(({role,content})=>({role,content})),msgs);
});
test("messages: JSON dialogue fallback and foreign fragments fail closed",()=>{
  const parts=splitTurns(JSON.stringify({observation:obs,actions:[speak]}),[speak],false,"A");
  assert.deepEqual(parts.messages.map(m=>m.role),["user","assistant","user"]);
  assert.throws(()=>splitTurns(context({...row,audience:{kind:"actor",actorId:"B"}}),[speak],false,"A"));
});

test("web debug: live managed character shows the actual transport messages",async t=>{
  const {startWebServer}=await import("../src/web-server.ts");
  const fs=await import("node:fs"),{tmpdir}=await import("node:os"),{join}=await import("node:path");
  const dir=fs.mkdtempSync(join(tmpdir(),"ws-messages-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {access,bodies}=setup();
  const server=await startWebServer({port:0,host:"127.0.0.1",dataDir:dir,assetsDir:null,game2Dir:null,
    modelAccess:access,protocol:"hybrid",debug:true,promptLayoutPath:"examples/prompts/messages.json"});
  try{
    const post=(path:string,value:unknown)=>fetch(server.url+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(value)});
    assert.ok((await post("/api/opening/confirm",{answers:{name:"比企谷",relation:"member"}})).ok);
    const result=await (await post("/api/speak/stream",{text:"我来了",recipients:["雪之下雪乃"]})).text();
    assert.match(result,/event: done/);
    assert.equal(bodies.length,1);
    const {snapshot}=await fetch(server.url+"/api/debug").then(r=>r.json()) as {snapshot:{calls:{messages:Message[]}[]}};
    const messages=snapshot.calls[0].messages;
    assert.match(messages[0].content,/雪之下雪乃/);
    assert.deepEqual(messages.map(({role,content})=>({role,content})),bodies[0].messages);
  }finally{await server.close();}
});

test("messages: compat switches (mergeConsecutiveUsers, wrapHistoryReply) and /api/prompts persistence + live apply",async t=>{
  const {startWebServer}=await import("../src/web-server.ts");
  const fs=await import("node:fs"),{tmpdir}=await import("node:os"),{join}=await import("node:path");
  const dir=fs.mkdtempSync(join(tmpdir(),"ws-prompts-api-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {access,bodies}=setup();
  const server=await startWebServer({port:0,host:"127.0.0.1",dataDir:dir,assetsDir:null,game2Dir:null,
    modelAccess:access,protocol:"hybrid",debug:true});
  try{
    const initial=await fetch(server.url+"/api/prompts").then(r=>r.json()) as {active:{mode:string};presets:{id:string}[];appliedLive:boolean};
    assert.equal(initial.active.mode,"messages");
    assert.equal(initial.appliedLive,true);
    assert.ok(initial.presets.length>=3);

    const saved=await fetch(server.url+"/api/prompts/presets",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({
        name:"测试严格交替预设",
        description:"测试合并相邻 user 与包装 assistant",
        apply:true,
        layout:{
          mode:"messages",
          mergeConsecutiveUsers:true,
          wrapHistoryReply:true,
          instructions:[{id:"custom-rule",task:"character",priority:99,content:"扮演{{char}}，位于{{location}}"}],
        },
      }),
    }).then(r=>r.json()) as {active:{mergeConsecutiveUsers?:boolean};presets:{id:string;name:string}[]};
    assert.equal(saved.active.mergeConsecutiveUsers,true);
    const custom=saved.presets.find(p=>p.name==="测试严格交替预设");
    assert.ok(custom);
    assert.ok(fs.existsSync(join(dir,"prompt-presets.json")));

    // Verify immediate live effect on the running modelAccess
    assert.ok((await fetch(server.url+"/api/opening/confirm",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({answers:{name:"比企谷",relation:"member"}})})).ok);
    await fetch(server.url+"/api/speak/stream",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:"你好",recipients:["雪之下雪乃"]})}).then(r=>r.text());
    assert.equal(bodies.length,1);
    assert.match(bodies[0].messages[0].content,/扮演雪之下雪乃/);
    // No consecutive user messages when mergeConsecutiveUsers is enabled
    for(let i=1;i<bodies[0].messages.length;i++){
      assert.notEqual(bodies[0].messages[i-1].role==="user"&&bodies[0].messages[i].role==="user",true);
    }

    // Disable sending custom preset instructions while preserving system contract
    const toggled=await fetch(server.url+"/api/prompts",{
      method:"PUT",
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({
        layout:{
          mode:"messages",
          sendInstructions:false,
          instructions:[{id:"custom-rule",task:"character",priority:99,content:"SHOULD_NOT_SEND"}],
        },
      }),
    }).then(r=>r.json()) as {active:{sendInstructions?:boolean}};
    assert.equal(toggled.active.sendInstructions,false);
    await fetch(server.url+"/api/speak/stream",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:"再见",recipients:["雪之下雪乃"]})}).then(r=>r.text());
    assert.equal(bodies.length,2);
    assert.ok(!bodies[1].messages.some((m:Message)=>m.content.includes("SHOULD_NOT_SEND")));

    // Delete custom preset
    const afterDel=await fetch(server.url+"/api/prompts/presets/"+encodeURIComponent(custom.id),{method:"DELETE"}).then(r=>r.json()) as {presets:{id:string}[]};
    assert.ok(!afterDel.presets.some(p=>p.id===custom.id));
  }finally{await server.close();}
});

