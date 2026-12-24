import assert from "node:assert/strict";
import {test,type TestContext} from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {openPlayerWorld} from "../src/adapters/player-world.ts";
import {object,type WorldProfile} from "../src/sdk/index.ts";
import {LOCATION_V1,type LocationV1} from "../src/sdk/services/location.ts";
import {STORY_FLAGS_V1,type StoryFlagsV1} from "../src/sdk/services/story-rules.ts";
import {offlineProfile} from "../src/worlds/wsp/offline.ts";
import {install,load,readPackage} from "../src/worlds/wsp/store.ts";

type Game=Awaited<ReturnType<typeof openPlayerWorld>>;
const sample="examples/wsp-runtime";
const act=(g:Game,id:string,args:Record<string,string>={})=>g.explicit({id,args});
const wait=(g:Game,n:number)=>act(g,"time.wait",{seconds:String(n)});
const choose=(g:Game,choice:string)=>act(g,"wsp.choose",{choice});
const start=(g:Game)=>g.opening!.confirm({name:"冬"});
const offers=(g:Game)=>g.host.history().filter(e=>e.type==="wsp.presented").map(e=>object(e.payload).id);
async function move(g:Game,destination="社团室"){
  await act(g,"navigation.move",{destination});
  await act(g,"time.continue");
}
function fixture(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"wsp-run-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const db=join(dir,"packages.sqlite"),file=join(dir,"game.sqlite");
  const {id,version}=install(sample,db);
  return {file,p:load(db,id,version)};
}
test("WSP runtime: opening and real context assembly respect owner and start date",async t=>{
  const {p}=fixture(t);
  const prompts=new Map<string,string>();
  const g=await openPlayerWorld(offlineProfile(p,"morning",(id,c)=>prompts.set(id,c.prompt)));
  try{
    assert.deepEqual(g.list(),[]);
    await start(g);
    assert.equal(g.host.service<LocationV1>(LOCATION_V1)!.current(),"庭院");
    await wait(g,300);
    assert.deepEqual(offers(g),[]);
    await move(g);
    await g.speak("你好",["小羽"]);await g.speak("早",["小林"]);
    assert.match(prompts.get("小羽")!,/重视亲手/);
    assert.doesNotMatch(prompts.get("小羽")!,/茶柜/);
    assert.match(prompts.get("小林")!,/茶柜/);
    assert.doesNotMatch(prompts.get("小林")!,/重视亲手/);
    for(const text of prompts.values()) assert.doesNotMatch(text,/未来|旧道具|剪纸彩排|选绘画/);
    assert.deepEqual(offers(g),["plan","lamp"]);
  }finally{await g.close();}
});
for(const cut of [true,false]) test("WSP runtime: GM priority, choice, reload and exclusive follow-up "+cut,async t=>{
  const {p,file}=fixture(t);
  const profile=offlineProfile(p,"morning"),g=await openPlayerWorld(profile,file);
  const branch=cut?"show":"color",other=cut?"color":"show";
  try{
    await start(g);await move(g);await wait(g,269);
    assert.deepEqual(offers(g),[]);
    await wait(g,1);
    assert.deepEqual(offers(g),["plan"]);
    await assert.rejects(choose(g,"show:done"));
    await choose(g,cut?"plan:cut":"plan:paint");
    await assert.rejects(choose(g,"plan:paint"));
    assert.equal(g.storyNode!("plan").lifecycle,"resolved");
    assert.equal(g.host.service<StoryFlagsV1>(STORY_FLAGS_V1)!.changes("paper").length,Number(cut));
  }finally{await g.close();}
  const resumed=await openPlayerWorld(offlineProfile(p,"morning"),file);
  try{
    assert.equal(resumed.opening!.current()!==null,true);
    await choose(resumed,"lamp:fixed");
    await wait(resumed,86400);
    assert.equal(resumed.storyNode!(branch).lifecycle,"active");
    assert.equal(resumed.storyNode!(other).lifecycle,"pending");
    await choose(resumed,cut?"show:done":"color:drawn");
    await wait(resumed,86400);
    assert.deepEqual(offers(resumed),["plan","lamp",branch]);
    assert.equal(resumed.storyNode!(other).lifecycle,"expired");
    assert.equal(resumed.storyNode!(branch).lifecycle,"resolved");
  }finally{await resumed.close();}
});
test("WSP runtime: leave during dispatch, return, expire without writing outcome",async t=>{
  const {p}=fixture(t);
  const g=await openPlayerWorld(offlineProfile(p,"morning"));
  try{
    await start(g);await move(g);await wait(g,270);
    await move(g,"庭院");
    await assert.rejects(choose(g,"plan:cut"));
    assert.deepEqual(offers(g),["plan"]);
    await move(g);
    assert.deepEqual(offers(g),["plan","lamp"]);
    await wait(g,86400);await wait(g,86400);
    await assert.rejects(choose(g,"lamp:fixed"));
    assert.equal(g.host.history().some(e=>e.type==="wsp.chosen"),false);
  }finally{await g.close();}
});
test("WSP runtime: excluded branches and incompatible presets fail before play",()=>{
  for(const patch of [{delivery:"message"},{cooldownSeconds:60},{participants:["yu"],requester:"lin"},{after:["cut","paint"]}]){
    const p=readPackage(sample);
    Object.assign(p.hooks[2],patch);
    assert.throws(()=>offlineProfile(p,"morning"));
  }
  const p=readPackage(sample);
  p.presets[0].hooks=["show"];
  assert.throws(()=>offlineProfile(p,"morning"),/predecessor/);
});
test("WSP runtime: alternate opening, immutable preset pin and cold plugin replacement",async t=>{
  const {p,file}=fixture(t);
  p.presets.push({...p.presets[0],id:"inside",location:"hall"});
  const inside=offlineProfile(p,"inside"),other=offlineProfile(p,"morning");
  assert.notEqual(inside.id,other.id);
  const replacement:WorldProfile={...inside,plugins:inside.plugins.map((e):WorldProfile["plugins"][number]=>e.module.id==="wsp-readiness"?
    {...e,module:{...e.module,id:"fixture-readiness",version:"1.0.1",inject:[],apply(ctx){
      ctx.provide(e.module.provides[0],{matches:(id:string)=>id==="plan"});
    }}}:e)};
  for(const id of ["wsp-readiness","wsp-hooks"]){
    await assert.rejects(openPlayerWorld({...inside,plugins:inside.plugins.filter(e=>e.module.id!==id)}));
  }
  const g=await openPlayerWorld(replacement,file);
  try{
    await start(g);await wait(g,300);
    assert.equal(g.host.service<LocationV1>(LOCATION_V1)!.current(),"社团室");
    assert.deepEqual(offers(g),["plan"]);
    await choose(g,"plan:paint");
    assert.deepEqual(offers(g),["plan"]);
  }finally{await g.close();}
  await assert.rejects(openPlayerWorld(other,file));
  const reopened=await openPlayerWorld(replacement,file);
  try{assert.equal(reopened.storyNode!("plan").lifecycle,"resolved");}finally{await reopened.close();}
});
test("WSP runtime CLI plays an isolated offline session",()=>{
  const r=spawnSync(process.execPath,["src/worlds/wsp/play.ts"],{encoding:"utf8",input:["冬","前往 社团室","对话 小羽 早","等待 300","2","等待 86400","退出"].join("\n")});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/我听到了/);
  assert.match(r.stdout,/绘画彩排/);
  assert.doesNotMatch(r.stdout,/剪纸彩排/);
});
