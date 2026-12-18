import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {profileCampus} from "../src/profile-demo.ts";
import {childhoodTopics} from "../src/backstory-demo.ts";
import {pastSession,withBackstory} from "../src/adapters/backstory.ts";
import {backstory,PAST_CONTEXT,PAST_VIEW,type PastView,type PastEntry} from "../src/plugins/backstory/index.ts";
import {OPENING_V1,type OpeningV1} from "../src/sdk/services/opening.ts";
import type {PluginModule} from "../src/sdk/index.ts";
import type {ContextSourceV1} from "../src/sdk/services/context.ts";
import {WORLD_CLOCK_V1,type WorldClockV1} from "../src/sdk/services/world-clock.ts";
import {EVIDENCE_V2,type EventEvidenceV2} from "../src/sdk/services/evidence-events.ts";

const topics=()=>childhoodTopics("同桌");
const draft={personal:{name:"新生甲",biography:"我和同桌从小认识。"}};
const claim="我记得他答应每周写一封信。";
const secret="那封信里夹了银杏叶。";
const pick=(option:string)=>async()=>({kind:"pick" as const,option});
const setup=async(path=":memory:",provider=backstory)=>{
  const prompts:string[]=[];
  const {school,profile}=profileCampus((_,prompt)=>prompts.push(prompt),true);
  const g=await school.open(withBackstory(profile,topics(),provider),path);
  const past=pastSession(g.host)!;
  const source=g.host.service<ContextSourceV1>(PAST_CONTEXT)!;
  const read=(playerText:string,actorId="同桌",visibleCharacterIds=[actorId])=>
    source.read({scope:"actor",actorId,visibleCharacterIds,location:"教室",playerText}).map(r=>JSON.parse(r.text));
  const start=async(input=draft)=>g.player.confirm((await g.player.propose(input)).id);
  return {g,past,source,read,start,prompts};
};

test("private experiences and interpretations never establish player facts or leak across audiences",async()=>{
  const {g,past,source,read,start,prompts}=await setup();
  try{
    await start();
    await past.player.remember("unsent","private",secret);
    await past.player.remember("letters","account","只说了有空就写。");
    await past.actor("同桌","letters",async brief=>{
      assert.deepEqual(brief.options,[]);
      assert.deepEqual(brief.memories,[]);
      return {kind:"account",text:claim};
    });
    await past.gm("letters",async brief=>{
      assert.doesNotMatch(JSON.stringify(brief),/有空就写|银杏叶/);
      return {kind:"feeling",text:"我一直等着回信。"};
    });
    await past.actor("同桌","park",async()=>({kind:"experience",text:"我独自回到过那座公园。"}));
    await past.actor("同桌","park",async()=>({kind:"impression",text:"在我看来这人有点怕猫。"}));
    assert.deepEqual(read("天气"),[]);
    assert.deepEqual(read("写信","同桌",[]),[]);
    assert.deepEqual(read("写信","班长"),[]);
    assert.deepEqual(source.read({scope:"public"}),[]);
    assert.deepEqual(read("写信").map(r=>r.status),["subjective-only","subjective-only"]);
    assert.deepEqual(read("公园").map(r=>r.kind),["impression","experience"]);
    assert.deepEqual(past.player.read().map(x=>x.kind),["private","account"]);
    assert.doesNotMatch(JSON.stringify(past.player.read()),/等着回信|每周|怕猫|独自/);
    await g.speak("小时候说过写信吗？",["同桌"]);
    assert.match(prompts.at(-1)!,/每周写一封信/);
    assert.doesNotMatch(prompts.at(-1)!,/银杏叶|有空就写|怕猫/);
    assert.equal(g.host.history().filter(e=>e.type==="backstory.established").length,0);
  }finally{await g.close();}
});

test("GM may choose everyday history, player actions and major choices require specific consent",async()=>{
  const {g,past,read,start}=await setup();
  try{
    await start();
    const time=g.host.service<WorldClockV1>(WORLD_CLOCK_V1)!;
    const before=time.view();
    await past.gm("park",pick("cat"));
    assert.equal(read("公园")[0].status,"shared-history");
    await assert.rejects(past.gm("park",pick("rain")),/past_already_set/);
    await past.gm("letters",pick("talk"));
    await past.gm("farewell",pick("confess"));
    assert.deepEqual(read("分别前谈过写信和告白吗"),[]);
    const rows=past.player.read();
    assert.deepEqual(rows.map(r=>r.kind),["fact","pending","pending"]);
    assert.equal(rows[0].period,"小学毕业前后");
    assert.equal(rows[0].recordedAt,before.date+"T"+before.time);
    await assert.rejects(past.player.resolve("letters","weekly",true),/past_not_pending/);
    await assert.rejects(past.player.establish("letters","weekly"),/past_pending/);
    await past.player.resolve("farewell","confess",false);
    await assert.rejects(past.gm("farewell",pick("confess")),/past_declined/);
    await past.player.resolve("letters","talk",true);
    await assert.rejects(past.player.resolve("letters","talk",true),/past_already_set/);
    assert.equal(read("写信")[0].text,"分别前，两人谈过以后通信的事。");
    assert.deepEqual(read("告白"),[]);
    assert.deepEqual(time.view(),before);
    assert.equal(g.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read("同桌").length,0);
    assert.deepEqual(past.player.read().map(r=>r.topic),["park","letters"]);
    assert.equal(g.host.history().filter(e=>e.type==="backstory.established").length,2);
  }finally{await g.close();}
});

test("a later player disclosure adds only the witnessed words as a report, not past knowledge",async()=>{
  const {g,past,read,start}=await setup();
  try{
    await start();
    await past.player.remember("unsent","private",secret);
    assert.deepEqual(read("信"),[]);
    const said="当时我写信了，但没有寄出。";
    await g.speak(said,["同桌"]);
    const heard=read("信");
    assert.equal(heard.length,1);
    assert.equal(heard[0].text,said);
    assert.equal(heard[0].status,"player-statement-unverified");
    assert.doesNotMatch(JSON.stringify(heard),/银杏叶/);
    assert.deepEqual(read("信","管理员"),[]);
    await past.actor("同桌","letters",async brief=>{
      assert.deepEqual(brief.heard,heard);
      assert.doesNotMatch(JSON.stringify(brief),/银杏叶/);
      return {kind:"feeling",text:"那时曾经盼过回信。"};
    });
    assert.equal(past.player.read().length,1);
    assert.equal(g.host.history().filter(e=>e.type==="backstory.established").length,0);
  }finally{await g.close();}
});

test("identity, tier, recipients and disclosure cannot be spoofed by generated data",async()=>{
  const {g,past,start}=await setup();
  try{
    await assert.rejects(past.gm("park",pick("cat")),/past_unavailable/);
    await start();
    const before=g.host.history();
    await assert.rejects(past.actor("班长","park",async()=>({kind:"feeling",text:"x"})),/past_forbidden/);
    await assert.rejects(past.actor("同桌","letters",pick("talk") as never),/past_forbidden/);
    await assert.rejects(past.gm("unsent",async()=>({kind:"account",text:"隐私"})),/past_forbidden/);
    await assert.rejects(past.gm("park",pick("forged")),/past_invalid/);
    await assert.rejects(past.gm("farewell",async()=>({kind:"accept",option:"confess"}) as never),/past_forbidden/);
    await assert.rejects(past.gm("letters",async()=>({kind:"private",text:"替玩家编写内心"}) as never),/past_forbidden/);
    await assert.rejects(past.actor("同桌","park",async()=>({kind:"account",text:"x",owner:"shared"})),/past_invalid/);
    await assert.rejects(past.gm("park",async()=>({kind:"pick",option:"cat",text:"替换原文"})),/past_invalid/);
    await assert.rejects(past.player.remember("park","account","x".repeat(301)),/past_invalid/);
    assert.deepEqual(g.host.history(),before);
    await past.player.establish("letters","weekly");
    assert.equal(past.player.read()[0].kind,"fact");
  }finally{await g.close();}
});

test("unfamiliar openings, cancelled or stale generator replies do not supplement history",async()=>{
  const stranger=await setup();
  try{
    await stranger.start({personal:{name:"甲",biography:"我不认识同桌。"}});
    await assert.rejects(stranger.past.gm("park",pick("cat")),/past_unavailable/);
    await assert.rejects(stranger.past.player.establish("park","cat"),/past_unavailable/);
    assert.deepEqual(stranger.past.player.read(),[]);
  }finally{await stranger.g.close();}
  const {g,past,start}=await setup();
  try{
    await start();
    const stop=new AbortController();
    await assert.rejects(past.gm("park",async()=>{stop.abort();return {kind:"pick",option:"rain"};},stop.signal));
    let release!:()=>void;
    const stale=past.gm("park",async()=>{
      await new Promise<void>(resolve=>{release=resolve;});
      return {kind:"pick",option:"rain"};
    });
    await past.player.establish("park","cat");
    release();
    await assert.rejects(stale,/stale|revision/);
    assert.deepEqual(past.player.read().map(r=>r.option),["cat"]);
  }finally{await g.close();}
});

test("reopen retains pending choices and conflicting perspectives without replay or duplicate facts",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"past-")),path=join(dir,"game.sqlite");
  let s=await setup(path);
  try{
    await s.start();
    await s.past.actor("同桌","letters",async()=>({kind:"account",text:claim}));
    await s.past.player.remember("letters","account","我只说有空再写。");
    await s.past.gm("letters",pick("talk"));
    for(let i=0;i<2;i++){
      const before=s.g.host.history().length;
      await s.g.close();s=await setup(path);await s.g.catchUp();
      assert.equal(s.g.host.history().length,before);
      assert.equal(s.past.player.read().some(r=>r.kind==="pending"),i===0);
      if(i===0)await s.past.player.resolve("letters","talk",true);
      assert.deepEqual(s.read("写信").map(r=>r.status),["shared-history","subjective-only"]);
      assert.doesNotMatch(JSON.stringify(s.past.player.read()),/每周/);
    }
  }finally{await s.g.close();rmSync(dir,{recursive:true,force:true});}
});

test("a burst of interpretations cannot push an established fact out of recall",async()=>{
  const {g,past,read,start}=await setup();
  try{
    await start();
    await past.gm("park",pick("cat"));
    for(let i=0;i<13;i++){
      await past.actor("同桌","park",async()=>({kind:"impression",text:"关于公园的印象"+i}));
    }
    const recalled=read("公园");
    assert.equal(recalled.length,12);
    assert.equal(recalled[0].status,"shared-history");
    assert.equal(recalled[1].text,"关于公园的印象12");
  }finally{await g.close();}
});

test("a separate read-only archive can supply the same player and actor views without the recording plugin",async()=>{
  const archived:PastEntry={topic:"park",period:"小学",recordedAt:"2025-04-08T08:00:00",text:"曾在公园一起读过童话。",
    kind:"fact",option:"read",author:"player",owner:"shared"};
  const archive:PluginModule={
    id:"past-archive",version:"1.0.0",inject:[OPENING_V1],provides:[PAST_CONTEXT,PAST_VIEW],
    apply(ctx){
      const opening=ctx.get(OPENING_V1) as OpeningV1;
      const enabled=()=>opening.current()?.answers.relationship==="childhood";
      ctx.provide(PAST_VIEW,{
        player:()=>enabled()?[structuredClone(archived)]:[],
        brief(){throw Error("archive_readonly");},
      } satisfies PastView);
      ctx.provide(PAST_CONTEXT,{
        read(q){
          if(!enabled() || q.scope!=="actor" || q.actorId!=="同桌" || !q.visibleCharacterIds.includes(q.actorId) ||
            !q.playerText.includes("公园"))return [];
          return [{id:"archive",revision:"1",audience:{kind:"actor",actorId:q.actorId},
            priority:70,required:false,stability:"long-term",text:JSON.stringify({text:archived.text})}];
        },
      } satisfies ContextSourceV1);
    },
  };
  const {g,past,start,prompts}=await setup(":memory:",archive);
  try{
    assert.deepEqual(past.player.read(),[]);
    await start();
    assert.deepEqual(past.player.read(),[archived]);
    await g.speak("还记得公园吗？",["同桌"]);
    assert.match(prompts.at(-1)!,/一起读过童话/);
    await assert.rejects(past.gm("park",pick("cat")),/command_unavailable/);
  }finally{await g.close();}
  const {school,profile}=profileCampus(undefined,true);
  const missing={...backstory,inject:[...backstory.inject,"world.missing-dependency.v1"]};
  await assert.rejects(school.open(withBackstory(profile,topics(),missing)),/plugin_dependency_missing/);
});

test("past module can be omitted or cold replaced and invalid templates fail at mount",async()=>{
  const {school,profile}=profileCampus(undefined,true);
  const game=await school.open(profile);
  try{assert.equal(pastSession(game.host),undefined);}finally{await game.close();}
  const replaced=await setup(":memory:",{...backstory,version:"1.0.1",apply(ctx,c){backstory.apply(ctx,c);}});
  try{
    await replaced.start();
    await replaced.past.gm("park",pick("rain"));
    assert.match(replaced.read("公园")[0].text,/避雨/);
  }finally{await replaced.g.close();}
  assert.throws(()=>withBackstory(profile,[{...topics()[0],actor:"路人"}]),/past_relation_invalid/);
  assert.throws(()=>withBackstory(profile,[{...topics()[0],relation:"stranger"}]),/past_relation_invalid/);
  await assert.rejects(school.open(withBackstory(profile,[topics()[0],topics()[0]])),/past_invalid/);
  await assert.rejects(school.open(withBackstory(profile,[{...topics()[0],tier:"private"}])),/past_invalid/);
});
