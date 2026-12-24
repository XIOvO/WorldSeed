import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startWebServer } from "../src/web-server.ts";
import { debugDemo } from "../src/debug-demo.ts";
import { createTrace } from "../src/adapters/debug-panel.ts";

test("inspector is opt-in and refuses public binding",async t => {
  await assert.rejects(startWebServer({debug:true,host:"0.0.0.0"}),/debug_loopback_required/);
  const dir = mkdtempSync(join(tmpdir(),"ws-default-"));
  const app = await startWebServer({port:0,dataDir:dir});
  t.after(async()=>{ await app.close(); rmSync(dir,{recursive:true}); });
  assert.equal(app.debugUrl,undefined);
});

test("loopback observer cannot play, pollute state or carry calls across a save switch",async t=>{
  const dir = mkdtempSync(join(tmpdir(),"ws-inspector-"));
  const app = await startWebServer({port:0,dataDir:dir,debug:true});
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true});});
  const {origin,hash} = new URL(app.debugUrl!);
  assert.notEqual(app.url,origin);
  const headers = {Authorization:"Bearer "+hash.slice(1)};
  const api = origin+"/api/debug";
  assert.equal((await fetch(api)).status,401);
  assert.equal((await fetch(api,{headers:{...headers,Origin:app.url}})).status,403);
  assert.equal((await fetch(api,{method:"POST",headers})).status,405);
  assert.equal((await fetch(api+"?source=demo",{headers})).status,404);
  assert.equal((await fetch(origin+"/api/state",{headers})).status,404);
  const inspect = async()=>{
    const r = await fetch(api,{headers});
    assert.equal(r.status,200);
    assert.equal(r.headers.get("cache-control"),"no-store");
    assert.equal(r.headers.has("access-control-allow-origin"),false);
    return (await r.json()).snapshot;
  };
  async function game(path:string,body?:object) {
    const res = await fetch(app.url+"/api/"+path,body ? {method:"POST",body:JSON.stringify(body)} : {});
    assert.ok(res.ok,path);
    return res.json();
  }
  const initial=await inspect();
  assert.equal(initial.openingRequired,true);
  assert.deepEqual(initial.present,[]);
  assert.deepEqual(initial.calls,[]);
  const open=await game("opening/confirm",{answers:{name:"测试",relation:"member"}});
  const checkpoint=await game("saves/checkpoint",{label:"开局"});
  await game("speak",{text:"图书馆见。apiKey=hideMe",recipients:[open.actors[0]]});
  const before=await game("state");
  const s=await inspect();
  assert.deepEqual(await inspect(),s);
  assert.deepEqual(await game("state"),before);
  assert.ok(s.total>initial.total);
  assert.equal(s.calls[0].mode,"rule");
  assert.match(s.calls[0].input,/图书馆见/);
  assert.equal(s.calls[0].usage,undefined);
  assert.deepEqual(s.profile.l1,[]);
  assert.ok(s.profile.l0.length>0);
  assert.doesNotMatch(JSON.stringify(s),/hideMe/);
  assert.doesNotMatch(JSON.stringify(before),/ws-inspector|systemPrompt|"calls":/);
  await game("saves/load",{number:checkpoint.saved.number});
  const other=await inspect();
  assert.notEqual(other.save,s.save);
  assert.deepEqual(other.calls,[]);
  assert.doesNotMatch(JSON.stringify(other),/图书馆见/);
});

test("three-day isolated campus exposes actual CIF, evidence, daily entries and injected recall",async()=>{
  const demo=await debugDemo();
  const a=demo("同桌"), b=demo("班长");
  assert.equal(a.clock?.day,3);
  assert.ok(a.profile?.cif?.length && a.profile.l2?.length && a.profile.l3?.length);
  const c=a.calls.find(c=>c.input.includes("暗号是什么") && c.recall.length>0)!;
  assert.equal(c.mode,"offline");
  assert.match(c.system!,/Decide/);
  assert.match(c.output!,/海棠/);
  assert.match(c.input,/world.context-source.recall.v1/);
  assert.match(JSON.stringify(c.recall),/海棠/);
  assert.match(JSON.stringify(a.profile.l1),/海棠/);
  // The reply is public in class. The private phone message also contained a location.
  assert.ok(b.profile?.l0?.some(e=>e.sourceType==="talk.spoke" && JSON.stringify(e.payload).includes("海棠")));
  assert.doesNotMatch(JSON.stringify(b.profile),/集合地点在图书馆/);
  assert.ok(b.profile?.l1);
  assert.doesNotMatch(JSON.stringify(b.profile.l1),/海棠/);
  assert.doesNotMatch(JSON.stringify(demo("管理员").profile),/海棠/);
  assert.deepEqual(a.issues,[]);
});

test("trace bounds and redacts data, filters unrelated sources and protects the model key",()=>{
  const tape=createTrace();
  for(let i=0;i<110;i++) tape.observe({actor:"a",ms:2,input:{password:"never-log"}});
  tape.observe({actor:"a",task:"character",providerId:"offline",mode:"offline",model:"fixture",
    system:"Authorization: Bearer hidden-value",ms:3,input:JSON.stringify({
      source:"world.context-source.recall.v1",audience:{kind:"actor",actorId:"b"},text:"{}",
      apiKey:"never-log"}),error:"transport_failed"});
  assert.equal(tape.list().length,100);
  assert.deepEqual(tape.list()[0].recall,[]);
  assert.doesNotMatch(JSON.stringify(tape.list()),/never-log|hidden-value/);
});
