import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { boot } from "../src/host/boot.ts";
import { profileCampus } from "../src/profile-demo.ts";
import { schoolProfile, type ProfileInput } from "../src/adapters/player-profile.ts";
import { OPENING_GRANTS_V1, type OpeningGrantsV1 } from "../src/sdk/services/character-activation.ts";
import { COGNITION_CHECK_V4, type EventCognitionCheck } from "../src/sdk/services/event-consumers.ts";

const biography="我与小林从小认识，小学毕业后因为家庭搬迁而分别，直到高中二年级才重新回到故乡。\n"+
  "搬家后恰好住在班长家附近，管理员则是我母亲的妹妹。私下  想换社团。";
const personal={name:"新生甲",age:"17",grade:"高二",home:"海岸公寓",family:"只有我知道",biography};
const draft=(): ProfileInput=>({personal:{...personal},start:"classroom"});

test("a background proposes only supported ties and keeps dated clues and unparsed details private",async()=>{
  const {school,profile}=profileCampus();
  const g=await school.open(profile);
  try {
    const plan=g.player.preview(draft());
    assert.deepEqual(plan.selections.map(row=>row.relation),["childhood","nearby","aunt"]);
    assert.equal(plan.selections[0].evidence[0].evidence,"我与小林从小认识");
    assert.deepEqual(plan.events.map(e=>[e.when,e.possibleActor]),[["小学毕业后","relationship"],["高中二年级",undefined]]);
    assert.deepEqual(plan.unassigned,["私下  想换社团"]);
    assert.equal(plan.answers.biography,biography);
    assert.deepEqual(plan.audience.map(a=>a.grants.flatMap(r=>r.fields.map(f=>f.value))),[["新生甲"],[],["新生甲"]]);
    assert.doesNotMatch(JSON.stringify(plan.audience),/毕业|社团|搬迁|联络|故乡|公寓|高二|只有我知道/);
    const other=g.player.preview({personal:{name:"甲",biography:"我和同桌不是青梅竹马。我不认识班长。"},start:"library"});
    assert.deepEqual(other.selections.map(r=>r.relation),["unknown","stranger","unknown"]);
    assert.deepEqual(other.audience.map(r=>r.grants.length),[0,1,0]);
    assert.deepEqual(other.audience[1].grants[0].fields,[]);
    assert.equal(other.location,"图书馆");
    assert.equal(g.player.current(),null);
  } finally {await g.close();}
});

test("cancel, revised or rejected previews and aborted confirmation never initialize a player",async()=>{
  const {school,profile}=profileCampus();
  const g=await school.open(profile);
  try {
    const before=g.host.history();
    const p=g.player;
    const first=p.preview(draft());
    p.cancel();
    await assert.rejects(p.confirm(first.id),/profile_preview_stale/);
    const old=p.preview(draft());
    const bad={...draft(),personal:{...personal,biography:"我和同桌不认识。我和同桌是青梅竹马。"}};
    assert.throws(()=>p.preview(bad),/profile_conflict:relationship/);
    await assert.rejects(p.confirm(old.id),/profile_preview_stale/);
    const revised=p.preview({...bad,decisions:{relationship:{relation:"old-friend"}}});
    assert.equal(revised.selections[0].manual,true);
    assert.equal(revised.selections[0].evidence.length,2);
    const latest=p.preview(draft());
    await assert.rejects(p.confirm(revised.id),/profile_preview_stale/);
    await assert.rejects(p.confirm(latest.id,AbortSignal.abort()));
    await assert.rejects(p.confirm(latest.id),/profile_preview_stale/);
    assert.deepEqual(g.host.history(),before);
    assert.equal(p.current(),null);
    assert.deepEqual(g.host.service<OpeningGrantsV1>(OPENING_GRANTS_V1)!.read("同桌"),[]);
    const retry=p.preview({personal:{name:"乙"},start:"library"});
    await p.confirm(retry.id);
    assert.equal(p.current()!.location,"图书馆");
    assert.deepEqual(p.current()!.answers,retry.answers);
  } finally {await g.close();}
});

test("reject malformed fields, unsupported choices and contact or shared history without recognition",async()=>{
  const {school,profile}=profileCampus();
  const g=await school.open(profile);
  try {
    const {preview}=g.player;
    for (const patch of [{age:"-1"},{age:"17岁"},{name:" "},{name:"a\nb"},{biography:"甲".repeat(4001)},{biography:"甲\u0000乙"},{wrong:"extra"}])
      assert.throws(()=>preview({...draft(),personal:{...personal,...patch}}));
    assert.throws(()=>preview({...draft(),start:"missing"}),/opening_answers_invalid/);
    assert.throws(()=>preview({...draft(),decisions:{missing:{relation:"aunt"}}}),/profile_field_unknown/);
    assert.throws(()=>preview({...draft(),decisions:{monitor:{relation:"nearby",shared:"一起玩"}}}),/opening_unshared_detail/);
    assert.throws(()=>preview({...draft(),decisions:{monitor:{relation:"stranger",contact:"in-touch"}}}),/opening_unshared_detail/);
    assert.throws(()=>preview({...draft(),decisions:{monitor:{relation:"neighbor",shared:"甲".repeat(161)}}}),/opening_answers_invalid/);
    assert.equal(g.player.current(),null);
  } finally {await g.close();}
});

test("templates reject private and cross-person grants and mismatched world configuration",async()=>{
  assert.throws(()=>schoolProfile([{actor:"甲",key:"a",label:"同学",aliases:[]},
    {actor:"乙",key:"b",label:"同桌",aliases:["同学"]}],[]),/profile_alias_ambiguous/);
  for (const field of ["home","biography","shared-monitor","contact-monitor"]) {
    const {school,profile}=profileCampus();
    const entry=profile.plugins.find(p=>p.module.id==="world-opening")!;
    const config=entry.config as {relationships:{options:{fields:string[]}[]}[]};
    config.relationships[0].options.at(-1)!.fields.push(field);
    await assert.rejects(school.open(profile),/profile_template_mismatch/);
    await assert.rejects(boot(profile),/opening_config_invalid/);
  }
});

test("a compatible opening provider can be substituted before boot",async()=>{
  const {school,profile}=profileCampus();
  const plugins=profile.plugins.map(p=>p.module.id==="world-opening"
    ? {...p,module:{...p.module,version:"1.3.1"}} : p);
  const g=await school.open({...profile,plugins});
  try {
    const plan=g.player.preview(draft());
    await g.player.confirm(plan.id);
    for(const {actor,grants} of plan.audience)
      assert.deepEqual(g.host.service<OpeningGrantsV1>(OPENING_GRANTS_V1)!.read(actor),grants);
  } finally {await g.close();}
});

test("only the reviewed copy is committed, activated and restored with per-person disclosure",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"profile-"));
  const path=join(dir,"play.sqlite");
  const prompts:string[]=[];
  const {school,profile}=profileCampus((_,prompt)=>prompts.push(prompt));
  let g=await school.open(profile,path);
  const cognition=()=>g.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.read("同桌").find(e=>e.id==="social-player")!.text;
  try {
    const input=draft();
    input.decisions={relationship:{relation:"childhood",shared:"小学毕业后搬家分开",contact:"lost-touch"},
      monitor:{relation:"neighbor",shared:"上月在楼下见过",contact:"in-touch"}};
    const plan=g.player.preview(input);
    const expected=structuredClone(plan.answers);
    input.personal.name="另一人";
    plan.answers.name="篡改";
    await g.player.confirm(plan.id);
    await assert.rejects(g.player.confirm(plan.id),/profile_preview_stale/);
    assert.throws(()=>g.player.preview(input),/profile_unavailable/);
    for(let pass=0;pass<2;pass++){
      if(pass){await g.close();g=await school.open(profile,path);await g.catchUp();}
      assert.deepEqual(g.player.current()!.answers,expected);
      assert.deepEqual(g.phone!.contacts(),[]);
      const grants=g.host.service<OpeningGrantsV1>(OPENING_GRANTS_V1)!;
      for(const row of plan.audience) assert.deepEqual(grants.read(row.actor),row.grants);
      assert.match(JSON.stringify(grants.read("班长")),/上月在楼下见过/);
      assert.doesNotMatch(JSON.stringify(grants.read("班长")),/小学毕业|途絶/);
      await g.speak("你好",["同桌"]);
      const prompt=prompts.at(-1)!;
      for(const text of [prompt,cognition()]){
        assert.match(text,/子どもの頃/);
        assert.match(text,/小学毕业后搬家分开/);
        assert.match(text,/連絡が途絶えていた/);
        assert.doesNotMatch(text,/海岸公寓|只有我知道|换社团|上月在楼下|母の妹|篡改|另一人/);
      }
    }
    for(const type of ["opening.confirmed","cognition.initialized"])
      assert.equal(g.host.history().filter(e=>e.type===type).length,1);
  } finally {await g.close();rmSync(dir,{recursive:true,force:true});}
});
