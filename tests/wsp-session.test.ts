import assert from "node:assert/strict";
import {test,type TestContext} from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {install,load,readPackage} from "../src/worlds/wsp/store.ts";
import {openSession} from "../src/worlds/wsp/session.ts";
import {startInspector} from "../src/adapters/debug-http.ts";

type Game=Awaited<ReturnType<typeof openSession>>["game"];
const sample="examples/wsp-runtime";
function temp(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),"wsp-session-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return root;
}
async function confirm(g:Game,text:string){
  const r=await g.interpret(text);
  assert.equal(r.kind,"confirmation");
  return g.confirm(r.preview.id);
}
const wait=(g:Game,n:number)=>g.explicit({id:"time.wait",args:{seconds:String(n)}});
async function arrive(g:Game){
  await g.opening!.confirm({name:"冬"});
  await confirm(g,"我想去社团室");
  await g.explicit({id:"time.continue",args:{}});
}
test("WSP session: three days across SQLite restart, private recall and committed story evidence",async t=>{
  const dir=temp(t),db=join(dir,"library.sqlite"),file=join(dir,"session.sqlite");
  const {id,version}=install(sample,db);
  const a=await openSession(load(db,id,version),"morning",file);
  try{
    const g=a.game;
    await arrive(g);
    await confirm(g,"等5分钟");
    await confirm(g,"我选剪纸");
    await g.speak("展演需要什么材料",["小羽"]);
    await g.phone!.addContact("小羽");
    await g.phone!.send(1,"暗号是紫藤花","msg1");
    assert.equal(g.phone!.history(1).length,2);
    const d=a.snapshot("小羽");
    assert.equal(d.wsp.unread,1);
    assert.equal(d.wsp.hooks.find(h=>h.id==="plan")!.result,"cut");
    assert.equal(d.wsp.flags.find(f=>f.id==="paper")!.value,true);
    assert.equal(d.profile!.l1!.length,0);
    assert.doesNotMatch(JSON.stringify(a.snapshot("小林").profile),/紫藤花/);
    const m=await wait(g,86400);
    assert.deepEqual(m.maintenance.memory.failures,[]);
    assert.equal(m.maintenance.memory.recorded,2);
    const l1=JSON.stringify(a.snapshot("小羽").profile!.l1);
    assert.match(l1,/选择了剪纸/);assert.match(l1,/展演需要/);assert.match(l1,/紫藤花/);
    assert.doesNotMatch(l1,/选择了绘画/);
  }finally{await a.game.close();}
  const b=await openSession(load(db,id,version),"morning",file);
  try{
    const g=b.game;
    assert.equal(g.phone!.history(1).length,2);
    assert.equal(g.storyNode!("show").lifecycle,"active");
    assert.equal(g.storyNode!("color").lifecycle,"pending");
    await g.speak("昨天的暗号是什么",["小羽"]);
    const first=b.snapshot("小羽").calls[0];
    assert.match(JSON.stringify(first.recall),/紫藤花/);
    await g.speak("昨天的暗号是什么",["小林"]);
    assert.doesNotMatch(b.snapshot("小林").calls[0].input,/紫藤花/);
    assert.doesNotMatch(JSON.stringify(b.snapshot("小林").profile),/紫藤花/);
    await confirm(g,"我选择展示剪纸");
    await wait(g,86400);
    const end=b.snapshot("小羽");
    assert.equal(end.clock!.day,3);
    assert.equal(end.profile!.l1!.length,2);
    assert.equal(end.wsp.hooks.find(h=>h.id==="show")!.phase,"resolved");
    assert.equal(g.host.history().filter(e=>e.type==="phone.posted").length,2);
    assert.deepEqual(end.issues,[]);
  }finally{await b.game.close();}
});
test("WSP session: limited input rejects ambiguous, cancelled and unavailable actions",async()=>{
  const {game:g}=await openSession(readPackage(sample),"morning");
  try{
    await g.opening!.confirm({name:"夏"});
    const n=g.host.history().length;
    for(const input of ["我不去社团室","我去社团室再等3分钟","我选剪纸","我去月球","等30小时"]){
      assert.notEqual((await g.interpret(input)).kind,"confirmation",input);
    }
    const result=await g.interpret("去社团室");
    assert.equal(result.kind,"confirmation");
    g.cancel(result.preview.id);
    await assert.rejects(g.confirm(result.preview.id));
    assert.equal(g.host.history().length,n);
  }finally{await g.close();}
});
test("WSP session: authored outreach needs contact and sends at most once in its hour",async()=>{
  const p=readPackage(sample);
  p.characters[0].outreachHour=9;
  await assert.rejects(openSession(p,"morning"),/invalid outreach/);
  p.characters[0].outreachReason="询问是否有空";
  const {game:g}=await openSession(p,"morning");
  try{
    await arrive(g);
    await g.phone!.addContact("小羽");
    await wait(g,3569);assert.equal(g.phone!.history(1).length,0);
    await wait(g,1);await wait(g,20);
    assert.deepEqual(g.phone!.history(1).map(m=>m.actor),["小羽"]);
  }finally{await g.close();}
});
test("WSP session: live inspector is authenticated and read-only",async()=>{
  const s=await openSession(readPackage(sample),"morning");
  const server=await startInspector("web/dist",s.snapshot);
  try{
    const u=new URL(server.url),url=u.origin+"/api/debug?actor="+encodeURIComponent("小林");
    const headers={authorization:"Bearer "+u.hash.slice(1)};
    assert.equal((await fetch(url)).status,401);
    assert.equal((await fetch(url,{headers,method:"POST"})).status,405);
    const read=async()=> (await (await fetch(url,{headers})).json() as any).snapshot;
    assert.equal((await read()).openingRequired,true);
    await arrive(s.game);await wait(s.game,300);
    const n=s.game.host.history().length;
    const d=await read();
    assert.equal(d.actor,"小林");assert.equal(d.wsp.id,"lantern");
    assert.equal(d.wsp.hooks.find((h:{id:string})=>h.id==="plan").phase,"active");
    assert.equal(d.location,"社团室");assert.equal(s.game.host.history().length,n);
  }finally{await server.close();await s.game.close();}
});
test("WSP session: CLI combines chat, phone and confirmed choices",()=>{
  const input=["冬","加好友 小羽","我想去社团室","确认","小羽，早","加好友 小羽","私信 小羽 你好","记录 小羽","等5分钟","确认","我选绘画","确认","等待 86400","退出"].join("\n");
  const r=spawnSync(process.execPath,["src/worlds/wsp/play.ts","--session"],{input,encoding:"utf8"});
  assert.equal(r.status,0,r.stderr);
  assert.match(r.stdout,/请在角色在场时/);
  assert.match(r.stdout,/收到消息了/);
  assert.match(r.stdout,/绘画彩排/);
  assert.doesNotMatch(r.stdout,/剪纸彩排/);
});
