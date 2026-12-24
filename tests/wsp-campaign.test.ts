import assert from "node:assert/strict";
import {test,type TestContext} from "node:test";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,rmSync,readdirSync,existsSync,writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {startWebServer} from "../src/web-server.ts";
import {install} from "../src/worlds/wsp/store.ts";
import {openingDraft} from "../src/adapters/opening-draft.ts";
import {campaignTickets,resumeCampaign,createCampaign} from "../src/worlds/wsp/campaign.ts";
import {VECTOR_RECALL_V1,VECTOR_SOURCE_V1,type VectorRecallV1} from "../src/sdk/services/vector-recall.ts";
import {RETRIEVAL_V1,type RetrievalV1,type CandidateSourceV1} from "../src/sdk/services/recall.ts";
import {loadUSearch} from "../src/adapters/usearch.ts";
import {DatabaseSync} from "node:sqlite";

const req={world:"lantern",version:"1.0.0",fields:{昵称:"冬"},text:"我和小羽在旧书店相识。私人资料：刚刚回城。"};
async function setup(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"campaign-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root=join(dir,"campaigns"),db=join(dir,"world-packages.sqlite");
  install("examples/wsp-runtime",db);
  const draft=await openingDraft(db,{...req,mode:"model"},async()=>({
    profile:"冬，刚刚回城。",scene:"清晨。",preset:"morning",questions:[],
    relationships:[{actor:"yu",evidence:"我和小羽在旧书店相识",shared:"旧书店相识",impression:"旧友",contact:true}]
  }));
  return {dir,db,draft,root};
}
test("campaign: HTTP draft and one-shot confirmed publication, no implicit legacy switch",async t=>{
  const {dir,root,db}=await setup(t);
  const app=await startWebServer({dataDir:dir,port:0});
  try{
    const post=(path:string,data:unknown)=>fetch(app.url+"/api/opening/"+path,{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
    const {ticket}=await (await post("draft",req)).json() as {ticket:string};
    assert.ok(ticket);assert.ok(!existsSync(root));
    assert.equal((await post("commit",{ticket,name:"冬",relationships:[]})).status,400);
    const replies=await Promise.all([post("commit",{ticket,name:"冬"}),post("commit",{ticket,name:"冬"})]);
    assert.deepEqual(replies.map(r=>r.status).sort(),[201,400]);
    const {campaign}=await replies.find(r=>r.ok)!.json() as {campaign:string};
    const archived=resumeCampaign(db,root,campaign);
    assert.deepEqual(readdirSync(root),[campaign]);
    assert.equal(archived.record.draft.player.fields[0].value,"冬");
    const s=await archived.open();
    try{assert.equal(s.game.opening!.current()!.answers.name,"冬");}finally{await s.game.close();}
    assert.equal((await (await fetch(app.url+"/api/state")).json() as any).opening.required,true);
  }finally{await app.close();}
});
test("campaign: invalid snapshot and mount failure leave no partial directory",async t=>{
  const {db,root,draft}=await setup(t),tickets=campaignTickets(db,root);
  const ticket=tickets.offer({...draft,digest:"bad"});
  await assert.rejects(tickets.confirm({ticket,name:"冬"}),/package_changed/);
  await assert.rejects(createCampaign(db,root,{...draft,start:{...draft.start,preset:"missing"}},"冬"));
  assert.deepEqual(readdirSync(root),[]);
  assert.throws(()=>resumeCampaign(db,root,"../unsafe"));
});
test("campaign: eight days, owner filtering, L2 then audited L3, graph expansion and restart",async t=>{
  const {db,root,draft}=await setup(t);
  const id=await createCampaign(db,root,draft,"冬");
  const saved=resumeCampaign(db,root,id);
  let s=await saved.open();
  const act=(id:string,args:Record<string,string>={})=>s.game.explicit({id,args});
  const revision=(actor:string,key:string)=>s.snapshot(actor).profile!.cif!.find(e=>e.id===key)!.revision;
  try{
    assert.deepEqual(s.game.phone!.contacts().map(c=>c.actor),["小羽"]);
    assert.match(JSON.stringify(s.snapshot("小羽").profile),/旧书店/);
    assert.doesNotMatch(JSON.stringify(s.snapshot("小林").profile),/旧书店/);
    assert.throws(()=>s.game.host.execute({type:"origins.seed",id:"duplicate",payload:null}));
    await act("navigation.move",{destination:"社团室"});await act("time.continue");
    await act("time.wait",{seconds:"300"});
    await act("wsp.choose",{choice:"plan:cut"});
    for(let day=1;day<=8;day++){
      await s.game.phone!.send(1,day===1?"暗号紫藤花":"每日联络"+day);
      await s.game.speak("早上好"+day,["小羽"]);
      const m=(await act("time.wait",{seconds:"86400"})).maintenance;
      assert.deepEqual(m.errors,[]);assert.deepEqual(m.cognition.failures,[]);
      assert.equal(revision("小羽","player-social"),"2");
      assert.equal(revision("小羽","player-belief"),"2");
      assert.equal(revision("小羽","player-style"),day>=5?"2":"1");
      assert.equal(revision("小羽","cif-values"),"1");
      assert.equal(revision("小林","player-style"),"1");
      if(day===1){
        const recall=s.game.host.service<RetrievalV1>(RETRIEVAL_V1)!;
        const ask=(actorId:string)=>recall.recall({actorId,text:"暗号紫藤花",location:"",visibleCharacterIds:[]});
        const hits=ask("小羽");
        assert.ok(hits.some(h=>h.document.content.includes("暗号紫藤花")));
        if(hasGraph()) assert.ok(hits.some(h=>h.document.content.includes("收到消息了")&&h.reason==="matched"));
        assert.doesNotMatch(JSON.stringify(ask("小林")),/暗号紫藤花|收到消息了/);
        await act("wsp.choose",{choice:"show:done"});
      }
      if(day===4){await s.game.close();s=await saved.open();}
    }
    assert.equal(s.snapshot().clock!.day,9);
    assert.equal(s.game.host.history().filter(e=>e.type==="origins.remembered").length,1);
    assert.equal(s.game.host.history().filter(e=>e.type==="wsp.chosen").length,2);
    assert.match(JSON.stringify(s.snapshot("小羽").profile!.l1),/旧书店/);
    assert.doesNotMatch(JSON.stringify(s.snapshot("小林").profile),/旧书店|紫藤花|刚刚回城/);
    await s.game.speak("暗号是什么",["小羽"]);
    assert.match(JSON.stringify(s.snapshot().calls[0].recall),/紫藤花/);
    assert.doesNotMatch(s.snapshot().calls[0].input,/刚刚回城/);
    await s.game.speak("暗号是什么",["小林"]);
    assert.doesNotMatch(s.snapshot().calls[0].input,/旧书店|紫藤花|刚刚回城/);
    await s.game.speak("我现在公开暗号紫藤花",["小羽"]);
    await s.game.speak("听见了吗",["小林"]);
    assert.match(s.snapshot().calls[0].input,/公开暗号紫藤花/);
  }finally{await s.game.close();}
  writeFileSync(join(root,id,"player.json"),JSON.stringify({...saved.record,name:"改名"}));
  await assert.rejects(resumeCampaign(db,root,id).open());
});
function hasGraph(){try{return !!createRequire(import.meta.url).resolve("graphology");}catch{return false;}}
test("campaign: 124 private L1 events, native candidate branch, recoverable vector cache",{skip:!loadUSearch(false)},async t=>{
  const {db,root,draft}=await setup(t);
  const id=await createCampaign(db,root,draft,"冬");
  const save=resumeCampaign(db,root,id);
  const s=await save.open();
  const file=join(root,id,"world.sqlite.vectors.sqlite");
  try{
    for(let i=0;i<62;i++)await s.game.phone!.send(1,i===19?"暮色灯塔计划":"普通记录"+i);
    await s.game.explicit({id:"time.wait",args:{seconds:"86400"}});
    const vector=s.game.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!;
    const source=s.game.host.service<CandidateSourceV1>(VECTOR_SOURCE_V1)!;
    const docs=s.snapshot("小羽").profile!.l1![0].entries.map(e=>({...e,kind:"entry" as const,day:1}));
    assert.ok(docs.length>=121);
    const q={actorId:"小羽",text:"暮色灯塔计划",location:"",visibleCharacterIds:[]};
    const hits=await vector.withQuery(q.actorId,q.text,()=>source.rank(q,docs,10));
    assert.ok(hits.some(h=>docs.find(d=>d.id===h.id)?.content.includes(q.text)));
    assert.deepEqual(source.rank(q,docs,10),[]);
  }finally{await s.game.close();}
  const index=new DatabaseSync(file,{readOnly:true});
  try{assert.ok(Number(index.prepare("SELECT count(*) AS n FROM vectors").get()!.n)>=121);}finally{index.close();}
  rmSync(file);
  const resumed=await save.open();
  try{assert.ok(await resumed.game.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!.refresh("小羽")>=121);}
  finally{await resumed.game.close();}
});
