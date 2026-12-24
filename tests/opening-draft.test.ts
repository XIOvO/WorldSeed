import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,rmSync,cpSync,mkdirSync,writeFileSync} from "node:fs";
import {fauxProvider,fauxAssistantMessage} from "@earendil-works/pi-ai";
import {startWebServer} from "../src/web-server.ts";
import {createModelAccess} from "../src/adapters/model-access.ts";
import {openingDraft} from "../src/adapters/opening-draft.ts";
import {install} from "../src/worlds/wsp/store.ts";

function setup(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"ws-opening-"));
  let close:(()=>Promise<void>)|undefined;
  t.after(async()=>{await close?.();rmSync(dir,{recursive:true,force:true});});
  const db=join(dir,"world-packages.sqlite"),pack=join(dir,"pack");
  cpSync("examples/wsp-runtime",pack,{recursive:true});
  mkdirSync(join(pack,"sources"));
  writeFileSync(join(pack,"sources/sources.jsonl"),'{"id":"book","title":"原创资料","edition":"1"}');
  writeFileSync(join(pack,"sources/references.jsonl"),'{"id":"intro","source":"book","locator":"开头"}');
  writeFileSync(join(pack,"canon/events.jsonl"),[1,3].map(day=>JSON.stringify({
    id:"e"+day,origin:"canon",refs:["intro"],at:"2026-05-0"+day+"T08:00:00",
    text:day===1?"昨日排练":"未来秘密",participants:["lin"],location:"hall"
  })).join("\n"));
  install(pack,db);
  return {dir,db,cleanup:(fn:()=>Promise<void>)=>{close=fn;}};
}
const request={world:"lantern",version:"1.0.0",fields:{"称呼":"小冬","偏好":["绘画","手工"],"次数":0,"公开":false},text:"我和小羽是旧识。她不知道我已回城。"};
const output={preset:"morning",profile:"小冬，喜欢绘画和手工。",scene:"清晨，庭院里还很安静。",
  relationships:[{actor:"yu",evidence:"我和小羽是旧识",shared:"从前认识",impression:"久未见面",contact:false}],questions:[]};
test("opening draft preserves custom fields and supports prose alone with no provider",async t=>{
  const {db}=setup(t);
  const d=await openingDraft(db,request,async()=>{throw Error("must not call");});
  assert.equal(d.start.at,"2026-05-02T08:00:00");
  assert.equal(d.start.location,"gate");
  assert.deepEqual(d.player.fields.map(f=>f.value),Object.values(request.fields));
  assert.deepEqual(d.relationships,[]);
  assert.equal((await openingDraft(db,{...request,fields:{}})).profile,request.text);
  await assert.rejects(openingDraft(db,{...request,mode:"model"}),/model_unavailable/);
  for(const patch of [{fields:{},text:""},{fields:{bad:{nested:true}}},{text:"a".repeat(8001)},{preset:"missing"},{flags:{ready:true}}])
    await assert.rejects(openingDraft(db,{...request,...patch}));
});
test("opening planner sends bounded timeline, validates actor evidence and never accepts invented state",async t=>{
  const {db}=setup(t);
  const ask={...request,mode:"model"};
  let count=0;
  const d=await openingDraft(db,ask,async(system,input)=>{
    count++;assert.match(system,/JSON/);assert.match(input,/昨日排练/);
    assert.doesNotMatch(input,/未来秘密|茶柜|未来认知|选择了绘画|重视亲手/);
    return output;
  });
  assert.equal(count,1);assert.equal(d.profile,output.profile);
  for(const patch of [{preset:"invented"},{flags:["paper"]},{relationships:output.relationships.concat(output.relationships)},
    ...[{actor:"ghost"},{evidence:"不存在的依据"},{contact:"yes"}].map(x=>({relationships:[{...output.relationships[0],...x}]}))])
    await assert.rejects(openingDraft(db,ask,async()=>({...output,...patch})),/model_invalid/);
  await assert.rejects(openingDraft(db,ask,async()=>output,AbortSignal.abort()),/abort/i);
});
test("web draft uses one opening model call via offline Pi transport and leaves the current save unopened",async t=>{
  const {dir,cleanup}=setup(t);
  const faux=fauxProvider({provider:"draft-local",models:[{id:"fixture"}],tokensPerSecond:100000});
  const access=createModelAccess({providers:{local:{provider:faux.provider,mode:"offline"}},
    models:{test:{provider:"local",model:"fixture"}},defaultModel:"test"});
  const app=await startWebServer({port:0,dataDir:dir,modelAccess:access});
  cleanup(()=>app.close());
  const current=async()=> (await (await fetch(app.url+"/api/state")).json() as {opening:unknown}).opening;
  const before=await current();
  const post=(origin:string,mode="model")=>fetch(app.url+"/api/opening/draft",{method:"POST",
    headers:{"Content-Type":"application/json",origin},body:JSON.stringify({...request,mode})});
  assert.equal((await post("https://example.org")).status,403);
  assert.equal((await post(app.url,"offline")).status,200);
  assert.equal(access.usage().calls,0);
  faux.setResponses([fauxAssistantMessage(JSON.stringify(output))]);
  const reply=await post(app.url);
  const body=await reply.json() as {draft:typeof output};
  assert.equal(reply.status,200,JSON.stringify(body));
  assert.equal(body.draft.scene,output.scene);
  assert.equal(access.usage().calls,1);
  assert.equal(access.usage().tasks[0].task,"opening");
  assert.deepEqual(await current(),before);
  assert.equal((before as {required:boolean}).required,true);
});
