import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { importCanon } from "../src/adapters/canon/import.ts";
import { publishBilingual, textDigest } from "../src/adapters/canon/bilingual.ts";
import { selectCanonOpening } from "../src/adapters/canon/runtime.ts";
import { composeCanonArc, type CanonArc } from "../src/adapters/canon/arc.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { STORY_V1, type StoryV1 } from "../src/sdk/services/story.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import { PLAYER_CAPABILITY_CATALOG_V1, type PlayerCapabilityCatalogV1 } from "../src/sdk/services/player-capability.ts";
import { boot } from "../src/host/boot.ts";
import { SCENE_ACTIONS, SCENE_READY, SCENE_RESULT } from "../src/plugins/canon-interaction/index.ts";
import { CANON_CONTEXT } from "../src/plugins/canon-context/index.ts";
import type { WorldProfile } from "../src/sdk/index.ts";
import type { PlayerCapabilityV1 } from "../src/sdk/services/player-capability.ts";
import { harness, arrive } from "./canon-runtime-fixture.ts";

type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const phase = (g:Game,id:string)=>g.host.service<StoryV1>(STORY_V1)!.status(id)?.phase;
const choices = (g:Game)=>g.host.service<PlayerCapabilityCatalogV1>(PLAYER_CAPABILITY_CATALOG_V1)!
  .list().map(row=>row.id).filter(id=>id.startsWith("encounter."));
const witnessed = (g:Game,id:string)=>g.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read(id)
  .filter(e=>e.sourceType==="encounter.chosen").map(e=>e.sourceSequence);
const choose = (g:Game,node:string,choice:string)=>g.explicit({id:"encounter."+node,args:{choice}});
const wait = (g:Game,seconds:number)=>g.explicit({id:"time.wait",args:{seconds:String(seconds)}});

async function setup(t:TestContext) {
  const dir = mkdtempSync(join(tmpdir(),"arc-"));
  const openGames = new Set<Game>();
  t.after(async()=>{for (const g of openGames) await g.close();rmSync(dir,{recursive:true,force:true});});
  const canon=join(dir,"book.sqlite"), file=join(dir,"book.epub"), save=join(dir,"save.sqlite");
  const bytes=zipSync({
    "META-INF/container.xml":strToU8('<container><rootfile full-path="book.opf"/></container>'),
    "book.opf":strToU8('<package><manifest><item id="p" href="p.xhtml"/></manifest><spine><itemref idref="p"/></spine></package>'),
    "p.xhtml":strToU8("<html><body><p>station</p><p>request</p><p>question</p><p>answer</p><p>detour</p></body></html>"),
  });
  writeFileSync(file,bytes);
  const book={id:"native",work:"harbour",role:"original" as const,volume:"1",edition:"one",language:"ja",file,paths:["p.xhtml"],chapter:"1"};
  const block=(n:number)=>"p.xhtml#block="+n;
  const ids=["a","b","c"], names=["task","question","answer","detour"];
  await importCanon({books:[book,{...book,id:"translation",role:"translation",language:"zh"}],
    entities:[...ids,"room"].map(id=>({id,kind:id==="room"?"place":"person",name:id,aliases:[]})),
    knowledge:[{source:book.id,sha256:textDigest(bytes),route:"main",samples:[],facts:[
      ...ids.map(id=>({id,subject:id,predicate:"role",kind:"setting" as const,scope:"public" as const,
        summary:"setting-"+id,review:"verified" as const,evidence:[{ref:block(1),role:"support" as const}]})),
      {id:"private",subject:"c",predicate:"thought",kind:"perspective",scope:"private",attributedTo:"c",
        summary:"private-secret",review:"verified",evidence:[{ref:block(1),role:"support"}]},
    ],events:names.map((id,i)=>({id,title:"future-secret-"+i,location:"room",participants:i===1?["a","c"]:ids,
      relation:i?"same_scene_day":"origin",anchor:i===3?"question":i?names[i-1]:null,evidence:[{ref:block(i+2),role:"body"}]}))}]},canon);
  const h=harness(book.work,"a","b","task","a",ids,"c");
  const cast = ids.map(actor=>{
    const path=join(dir,actor);
    const single=harness(book.work,actor,"other","task",actor);
    publishBilingual(canon,path,single.base,{canonDigest:textDigest(readFileSync(canon)),original:"native",
      translation:"translation",route:"main",actor,alignments:[{id:"first",original:[block(1)],translation:[block(1)],review:"verified"}],
      glossary:[],snapshots:[{scenario:"start",startAt:"2025-04-08T16:00:00",version:1,stage:"before",revision:1,
        through:block(1),knownFacts:[actor],sources:[{id:"s",kind:"fact",ref:actor}],references:[],social:[],
        entries:[{id:"self",version:1,kind:"identity",section:"self-model",sourceIds:["s"],text:"identity-"+actor}]}]});
    return {selected:selectCanonOpening(path,"start"),cif:join(path,"actors.cif.sqlite"),settings:[actor]};
  });
  const window={opens:"2025-04-08T16:00:00",closes:"2025-04-08T16:30:00"};
  const arc:CanonArc={cast,opening:h.scene.opening,offer:{...h.scene.offer!,member:"a"},followUps:[
    {...window,event:"question",node:"question",witnesses:["a","c"],prompt:"如何处理地图",after:{commission:"completed"},
      choices:[{id:"share",label:"展示地图"},{id:"keep",label:"收起地图"}]},
    {...window,event:"answer",node:"answer",witnesses:["a","b"],prompt:"询问路线",after:{node:"question",choice:"share"},
      choices:[{id:"ask",label:"指向北门"}]},
    {...window,event:"detour",node:"detour",witnesses:["c"],prompt:"换路",after:{node:"question",choice:"keep"},
      choices:[{id:"walk",label:"走向别处"}]},
  ]};
  const compose=(data=arc)=>composeCanonArc(h.base,canon,data);
  async function open(path=save,profile=compose()) {
    const g=await openPlayerWorld(profile,path);
    openGames.add(g);
    if (!g.opening!.current()) await g.opening!.confirm({name:"local"});
    return g;
  }
  return {...h,arc,save,open,compose,dir};
}

async function finish(g:Game) {
  const act=(id:string,args:Record<string,string>={})=>g.explicit({id,args});
  await act("commission.inspect");
  await act("commission.accept");
  await act("navigation.move",{destination:"hall"});
  await act("time.continue");
  await act("commission.prepare");
  await arrive(g);
  await act("commission.submit");
}

test("three independent releases, live choices and witnessed evidence survive a branch and reopen",async t=>{
  const h=await setup(t);
  let g=await h.open();
  await arrive(g);
  assert.equal(h.offers.length,1);
  assert.match(h.offers[0],/identity-b/);
  assert.doesNotMatch(h.offers[0],/identity-a|identity-c|future-secret/);
  for (const id of ["a","b","c"]) {
    await g.speak("hello",[id]);
    const prompt=h.prompts.at(-1)!;
    for (const name of ["a","b","c"]) {
      assert.equal(prompt.includes("identity-"+name),name===id);
      assert.equal(prompt.includes("setting-"+name),name===id);
    }
    assert.equal(prompt.includes("actual-request"),id!=="c");
    assert.doesNotMatch(prompt,/future-secret|private-secret|展示地图/);
  }
  assert.deepEqual(choices(g),[]);
  await assert.rejects(choose(g,"question","share"),/player_action_invalid/);
  await finish(g);
  assert.deepEqual(choices(g),["encounter.question"]);
  await g.close();
  const fork=join(h.dir,"branch.sqlite");
  copyFileSync(h.save,fork);
  g=await h.open();
  await choose(g,"question","share");
  assert.equal(phase(g,"question"),"completed");
  assert.deepEqual(choices(g),["encounter.answer"]);
  assert.equal(witnessed(g,"a").length,1);
  assert.deepEqual(witnessed(g,"c"),witnessed(g,"a"));
  assert.deepEqual(witnessed(g,"b"),[]);
  await assert.rejects(choose(g,"question","keep"),/player_action_invalid/);
  await choose(g,"answer","ask");
  await g.close();
  g=await h.open();
  await g.catchUp();
  assert.equal(h.offers.length,1);
  assert.equal(phase(g,"answer"),"completed");
  assert.equal(witnessed(g,"a").length,2);
  assert.equal(witnessed(g,"b").length,1);
  assert.equal(witnessed(g,"c").length,1);
  for (const id of ["a","b","c"]) {
    await g.speak("remember?",[id]);
    const prompt=h.prompts.at(-1)!;
    assert.equal(prompt.includes("展示地图"),id!=="b");
    assert.equal(prompt.includes("指向北门"),id!=="c");
    assert.doesNotMatch(prompt,/收起地图|future-secret/);
  }
  const other=await h.open(fork);
  await choose(other,"question","keep");
  assert.deepEqual(choices(other),["encounter.detour"]);
  await choose(other,"detour","walk");
  await wait(other,2000);
  assert.equal(phase(other,"answer"),"expired");
  assert.equal(phase(other,"detour"),"completed");
  assert.equal(phase(g,"answer"),"completed");
  await other.speak("remember?",["c"]);
  assert.match(h.prompts.at(-1)!,/收起地图/);
  assert.doesNotMatch(h.prompts.at(-1)!,/展示地图/);
});

test("no retroactive offer, actions require current presence and expire without a choice",async t=>{
  const h=await setup(t);
  const late=await h.open();
  await wait(late,601);
  await arrive(late);
  assert.equal(h.offers.length,0);
  assert.equal(phase(late,h.arc.offer.node),"expired");
  assert.deepEqual(choices(late),[]);
  const g=await h.open(":memory:");
  await arrive(g);
  await finish(g);
  assert.deepEqual(choices(g),["encounter.question"]);
  await g.explicit({id:"navigation.move",args:{destination:"hall"}});
  await g.explicit({id:"time.continue",args:{}});
  assert.deepEqual(choices(g),[]);
  const attempt=()=>g.host.execute({id:"forced",type:"encounter.choose",payload:{node:"question",choice:"share"}});
  assert.throws(attempt,/encounter_unavailable/);
  await arrive(g);
  assert.deepEqual(choices(g),["encounter.question"]);
  await wait(g,1800);
  assert.deepEqual(choices(g),[]);
  assert.throws(attempt,/encounter_unavailable/);
  assert.equal(phase(g,"answer"),"expired");
  assert.equal(witnessed(g,"a").length,0);
});

test("opening presets can suppress an already resolved request without replaying the source",async t=>{
  const h=await setup(t);
  h.arc.offer.openingAnswers={request:"open"};
  const opening=h.arc.opening as {fields:unknown[]};
  opening.fields.push({id:"request",kind:"choice",label:"请求",options:[
    {id:"open",label:"待处理"},{id:"done",label:"已另行解决"}]});
  for (const request of ["done","open"]) {
    const game=await openPlayerWorld(h.compose());
    try {
      await game.opening!.confirm({name:"local",request});
      await arrive(game);
      assert.equal(h.offers.length,request==="open"?1:0);
      assert.equal(phase(game,h.arc.offer.node),request==="open"?"triggered":undefined);
    } finally {await game.close();}
  }
});

test("a required witness leaving after the offer suspends the choice until they return",async t=>{
  const h=await setup(t);
  const world=h.compose();
  const profile={...world,plugins:world.plugins.map(p=>p.module.id!=="world-schedule"?p:{...p,config:{
    notices:[],trips:[{id:"away",actor:"c",from:"room",to:"hall",at:16*3600+300},
      {id:"back",actor:"c",from:"hall",to:"room",at:16*3600+480}],
  }})};
  const g=await h.open(":memory:",profile);
  await arrive(g);
  await finish(g);
  assert.deepEqual(choices(g),["encounter.question"]);
  await wait(g,300);
  assert.deepEqual(choices(g),[]);
  await assert.rejects(choose(g,"question","share"),/player_action_invalid/);
  assert.deepEqual(witnessed(g,"c"),[]);
  await wait(g,240);
  assert.deepEqual(choices(g),["encounter.question"]);
  await choose(g,"question","share");
  assert.equal(witnessed(g,"c").length,1);
});

test("a declined request unlocks only an explicitly authored alternative and never leaks the reason",async t=>{
  const h=await setup(t);
  h.choice.decline=true;
  const g=await h.open();
  await arrive(g);
  assert.deepEqual(choices(g),[]);
  const alt=structuredClone(h.arc);
  alt.followUps[0].after={commission:"declined"};
  const other=await h.open(":memory:",h.compose(alt));
  await arrive(other);
  assert.deepEqual(choices(other),["encounter.question"]);
  for (const actor of ["a","b","c"]) {
    await other.speak("hello",[actor]);
    assert.doesNotMatch(h.prompts.at(-1)!,/private-reason|actual-request|future-secret/);
  }
});

test("authority, cutoff, participant, branch and source-date mismatches fail before loading a save",async t=>{
  const h=await setup(t);
  const invalid=(change:(a:CanonArc)=>void,reason:RegExp)=>{
    const data=structuredClone(h.arc);
    change(data);
    assert.throws(()=>h.compose(data),reason);
  };
  invalid(a=>a.cast[0].selected.through="p.xhtml#block=2",/stage_mismatch/);
  invalid(a=>a.cast[1].selected.route="alternate",/stage_mismatch/);
  invalid(a=>a.cast[1].cif=a.cast[0].cif,/pin_mismatch/);
  invalid(a=>a.cast[0].settings=["private"],/setting_unavailable/);
  invalid(a=>a.followUps[0].witnesses.push("b"),/event_unavailable/);
  invalid(a=>a.followUps[2].after={node:"answer",choice:"ask"},/anchor_invalid/);
  invalid(a=>a.followUps[1].after={node:"question",choice:"nonexistent"},/dependency_invalid/);
  invalid(a=>a.followUps[1].closes="2025-04-09T00:00:01",/anchor_invalid/);
  invalid(a=>a.followUps[0].node=a.offer.node,/followup_invalid/);
  const g=await h.open();
  await arrive(g);
  await g.close();
  const before=readFileSync(h.save);
  const alt=structuredClone(h.arc);
  alt.followUps[0].witnesses=["a"];
  await assert.rejects(openPlayerWorld(h.compose(alt),h.save));
  assert.deepEqual(readFileSync(h.save),before);
});

test("optional arc can be omitted, required services fail closed and compatible providers replace cold",async t=>{
  const h=await setup(t);
  const bare=await boot(h.base);
  try {
    for (const name of [SCENE_ACTIONS,SCENE_READY,SCENE_RESULT,CANON_CONTEXT]) assert.equal(bare.service(name),undefined);
  } finally {await bare.close();}
  const profile=h.compose();
  for(const id of ["encounter-signals","encounter-actions","canon-context"]) {
    await assert.rejects(boot({...profile,plugins:profile.plugins.filter(p=>p.module.id!==id)}),/plugin_dependency_missing/);
  }
  const alternative:WorldProfile={...profile,plugins:profile.plugins.map(p=>{
    if (p.module.id==="encounter-signals") return { ...p,module:{...p.module,version:"1.0.1",apply(ctx) {
      ctx.provide(SCENE_READY,{matches:()=>false});
      ctx.provide(SCENE_RESULT,{occurredAt:()=>null});
    }}};
    if (p.module.id==="encounter-actions") return {...p,module:{...p.module,version:"1.0.1",apply(ctx) {
      ctx.provide(SCENE_ACTIONS,{namespaces:["encounter"],describe:()=>[],validate:()=>false,
        plan(){throw Error("unavailable");}} satisfies PlayerCapabilityV1);
    }}};
    if (p.module.id==="canon-context") return {...p,module:{...p.module,version:"2.0.1",apply(ctx) {
      ctx.provide(CANON_CONTEXT,{read:()=>[]});
    }}};
    return p;
  })};
  const g=await h.open(":memory:",alternative);
  await arrive(g);
  await g.speak("hello",["a"]);
  assert.equal(h.offers.length,0);
  assert.deepEqual(choices(g),[]);
  assert.match(h.prompts.at(-1)!,/identity-a/);
  assert.doesNotMatch(h.prompts.at(-1)!,/setting-a/);
});
