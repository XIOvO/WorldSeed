import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,rmSync} from "node:fs";
import {demoPhone} from "../src/phone-demo.ts";
import {withSocialPhone} from "../src/worlds/phone.ts";
import {openPlayerWorld} from "../src/adapters/player-world.ts";
import {startWebServer} from "../src/web-server.ts";
import {EVIDENCE_V2,type EventEvidenceV2} from "../src/sdk/services/evidence-events.ts";
import type {PhoneStateView} from "../web/src/types.ts";

test("social: fixed audiences, private notes, comments, sticker semantics and failure rollback",async()=>{
  const prompts=new Map<string,string>();
  const game=await openPlayerWorld(withSocialPhone(demoPhone((a,p)=>prompts.set(a,p))));
  try {
    await game.opening!.confirm({name:"新生",relationship:"new-student","private-note":"无"});
    const phone=game.phone!;
    await phone.addContact("同桌");
    await phone.publish("给自己的话",[]);
    await phone.publish("图书馆见",null,"classroom","once");
    await phone.publish("图书馆见",null,"classroom","once");
    await phone.addContact("班长");
    const list=phone.timeline()!;
    assert.equal(list.length,2);
    assert.deepEqual(list[0].audience,["同桌"]);
    assert.equal(list[0].comments.length,1);
    assert.equal(list[1].comments.length,0);
    await phone.comment(list[0].id,"下午四点");
    await phone.like(list[0].id,true);
    await phone.like(list[0].id,false);
    assert.deepEqual(phone.timeline()![0].likes,[]);
    const evidence=game.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
    assert.doesNotMatch(JSON.stringify(evidence.read("同桌")),/给自己的话/);
    assert.match(JSON.stringify(evidence.read("同桌")),/下午四点/);
    assert.doesNotMatch(JSON.stringify(evidence.read("班长")),/图书馆见|下午四点/);
    await phone.send(1,"[sticker:yui_happy]");
    assert.match(prompts.get("同桌")!,/太好啦/);
    const count=game.host.history().length;
    await assert.rejects(phone.send(1,"[sticker:unknown]"));
    await assert.rejects(phone.publish("x",["管理员"]));
    await assert.rejects(phone.publish("x",["同桌","同桌"]));
    await assert.rejects(phone.publish("",null,"https://example.org"));
    await assert.rejects(phone.comment(999,"x"));
    assert.equal(game.host.history().length,count);
  }finally{await game.close()}
});

test("social Web: real HTTP and SQLite, reactions, sticker reply, one evening offer per friend and save continuity",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"phone-social-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const open=(legacyPhone=false)=>startWebServer({dataDir:dir,port:0,legacyPhone});
  let server=await open();
  async function api(path:string,body?:object) {
    const res=await fetch(server.url+"/api/"+path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{});
    const data=await res.text();
    assert.ok(res.ok,data);
    return JSON.parse(data) as PhoneStateView;
  }
  try {
    await api("opening/confirm",{answers:{name:"测试",relation:"member"}});
    const start=await api("phone");
    assert.deepEqual(start.timeline,[]);
    const friends=start.contacts.map(c=>c.actor);
    assert.equal(friends.length,2);
    const photo=await api("phone/social",{kind:"publish",text:"",image:"club",audience:null,requestId:"post1"});
    const post=photo.timeline![0];
    assert.equal(post.likes.length,1);
    assert.equal(post.comments.length,1);
    await api("phone/social",{kind:"comment",post:post.id,text:"你好",requestId:"comment1"});
    const chat=await api("phone/send",{threadId:1,text:"[sticker:yui_happy]"});
    assert.match(chat.histories[1].at(-1)!.text,/^\[sticker:/);
    await api("wait",{seconds:6000});
    const evening=await api("phone");
    assert.equal(evening.timeline!.length,3);
    await server.close();
    server=await open();
    await api("wait",{seconds:60});
    assert.deepEqual((await api("phone")).timeline,evening.timeline);
    await server.close();
    server=await open(true);
    await api("opening/confirm",{answers:{name:"旧版",relation:"member"}});
    assert.equal((await api("phone")).timeline,null);
  } finally {await server.close()}
});
