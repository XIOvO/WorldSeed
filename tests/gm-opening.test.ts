import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { profileCampus } from "../src/profile-demo.ts";
import { offlineOpeningDirector } from "../src/adapters/gm-opening.ts";
import { OPENING_GRANTS_V1, type OpeningGrantsV1 } from "../src/sdk/services/character-activation.ts";
import { OPENING_STORY_FACTS } from "../src/plugins/opening/story-facts.ts";
import type { StoryFactsV1 } from "../src/sdk/services/story.ts";

const biography="我和小林从小认识，小学毕业后搬家分开。管理员也认识我。我即将转入本校。小林还不知道我要转学。我家和小林家以前有往来。私下打算搬走。";
const input={personal:{name:"新生甲",home:"私人住址",biography}};
const preferences=[{start:"library",from:"08:00:00",until:"09:00:00"}];
const suggestion={key:"transfer",value:"yes",evidence:"我即将转入本校"};

test("GM may propose but only a reviewed snapshot changes placement, Story and actor knowledge",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"gm-opening-"));
  const path=join(dir,"play.sqlite");
  const prompts:string[]=[];
  const {school,profile}=profileCampus((_,prompt)=>prompts.push(prompt),true);
  let g=await school.open(profile,path,{preferences});
  try{
    const history=g.host.history();
    const p=await g.player.propose(input);
    assert.equal(p.date,"2025-04-08");
    assert.equal(p.time,"08:00:00");
    assert.equal(p.location,"图书馆");
    assert.equal(p.origin,"preference");
    assert.equal(p.answers.relationship,"childhood");
    assert.equal(p.answers.librarian,"old-friend");
    assert.equal(p.answers.notice,"no");
    assert.equal(p.answers.visits,"yes");
    assert.equal(p.answers["visits-known"],undefined);
    assert.ok(p.changes.some(c=>c.key==="transfer" && c.evidence===suggestion.evidence));
    assert.doesNotMatch(JSON.stringify(p.audience),/私人住址|搬走|転入する予定|搬家|家族には付き合い/);
    assert.equal(g.player.current(),null);
    assert.deepEqual(g.host.history(),history);
    assert.deepEqual(g.list(),[]);
    assert.equal(g.host.service<StoryFactsV1>(OPENING_STORY_FACTS)!.occurredAt("transfer-planned"),null);
    const revised=g.player.preview({...p.draft,start:"classroom",followUps:{...p.draft.followUps,notice:"yes"}});
    await assert.rejects(g.player.confirm(p.id),/profile_preview_stale/);
    assert.deepEqual(g.host.history(),history);
    p.draft.personal.name="不应写入";
    revised.answers.name="不应写入";
    await g.player.confirm(revised.id);
    for(let pass=0;pass<2;pass++){
      if(pass){
        await g.close();
        g=await school.open(profile,path,{decide:async()=>{throw Error("unexpected regeneration");}});
        await g.catchUp();
      }
      assert.equal(g.player.current()!.answers.name,"新生甲");
      assert.equal(g.player.current()!.location,"教室");
      assert.ok(g.host.service<StoryFactsV1>(OPENING_STORY_FACTS)!.occurredAt("transfer-planned"));
      for(const row of revised.audience)
        assert.deepEqual(g.host.service<OpeningGrantsV1>(OPENING_GRANTS_V1)!.read(row.actor),row.grants);
      await g.speak("你好",["同桌"]);
      assert.match(prompts.at(-1)!,/転入する予定/);
      assert.doesNotMatch(prompts.at(-1)!,/不应写入|私人住址|搬走|家族には付き合い/);
      await assert.rejects(g.player.propose(input),/profile_unavailable/);
    }
    assert.equal(g.host.history().filter(e=>e.type==="opening.confirmed").length,1);
    assert.deepEqual(g.phone!.contacts(),[]);
  } finally {await g.close();rmSync(dir,{recursive:true,force:true});}
});

test("manual choices take priority, unrecognized or conflicting claims stay unresolved",async()=>{
  const {school,profile}=profileCampus(undefined,true);
  const g=await school.open(profile,":memory:",{preferences});
  try{
    const draft=await g.player.propose({...input,start:"classroom",decisions:{
      librarian:{relation:"stranger"},relationship:{relation:"unknown"}},followUps:{transfer:"no"}});
    assert.equal(draft.origin,"player");
    assert.equal(draft.location,"教室");
    assert.deepEqual(draft.changes,[]);
    assert.equal(draft.answers.notice,undefined);
    assert.equal(draft.answers.visits,undefined);
    assert.equal(draft.answers.librarian,"stranger");
    const tentative=await g.player.propose({personal:{name:"甲",biography:"如果我即将转入本校，管理员也许认识我。"}});
    assert.deepEqual(tentative.changes,[]);
    assert.equal(tentative.answers.transfer,undefined);
    await assert.rejects(g.player.propose({personal:{name:"甲",biography:"我即将转入本校。我不会转入本校。"}}),/gm_conflict:transfer/);
    await assert.rejects(g.player.confirm(tentative.id),/profile_preview_stale/);
    const retry=await g.player.propose(input);
    g.player.cancel();
    await assert.rejects(g.player.confirm(retry.id),/profile_preview_stale/);
    assert.equal(g.player.current(),null);
  } finally {await g.close();}
});

test("provider replacement receives a copy of a limited brief and cannot edit private fields or inject actions",async()=>{
  const {school,profile}=profileCampus(undefined,true);
  let result:unknown;
  const g=await school.open(profile,":memory:",{decide:async brief=>{
    assert.doesNotMatch(JSON.stringify(brief),/私人住址|新生甲|commit|confirm|sqlite/);
    brief.starts.push({id:"roof",label:"楼顶",location:"roof",preferred:true});
    brief.biography="伪造依据";
    return result;
  }});
  try{
    const before=g.host.history();
    for(const bad of [
      {start:"roof",suggestions:[]},
      {start:"classroom",suggestions:[],confirm:true},
      {start:"classroom",suggestions:[{...suggestion,shared:"任意散发"}]},
      {start:"classroom",suggestions:[{...suggestion,key:"biography"}]},
      {start:"classroom",suggestions:[{...suggestion,key:"relationship",value:"relative"}]},
      {start:"classroom",suggestions:[{...suggestion,evidence:"伪造依据"}]},
      {start:"classroom",suggestions:[suggestion,suggestion]},
      {start:"classroom",suggestions:[{...suggestion,key:"notice"}]},
    ]){
      result=bad;
      await assert.rejects(g.player.propose(input),/gm_proposal_invalid|opening_answers_invalid/);
    }
    assert.deepEqual(g.host.history(),before);
    result={start:"library",suggestions:[suggestion]};
    const p=await g.player.propose(input);
    assert.equal(p.answers.transfer,"yes");
    assert.equal(p.answers.biography,biography);
    assert.equal(p.location,"图书馆");
    assert.equal(g.player.current(),null);
    await g.player.confirm(p.id);
  } finally {await g.close();}
});

test("late GM results cannot replace a newer proposal, manual preview, cancellation or closed session",async()=>{
  const {school,profile}=profileCampus(undefined,true);
  let release!:()=>void, count=0;
  const g=await school.open(profile,":memory:",{decide:async brief=>{
    if(++count!==2) await new Promise<void>(resolve=>{release=resolve;});
    return offlineOpeningDirector(brief,new AbortController().signal);
  }});
  try{
    const late=assert.rejects(g.player.propose(input),{name:"AbortError"});
    const newer=await g.player.propose(input);
    release();
    await late;
    const edited=assert.rejects(g.player.propose(input),{name:"AbortError"});
    const manual=g.player.preview({...input,start:"classroom"});
    release();
    await edited;
    await assert.rejects(g.player.confirm(newer.id),/profile_preview_stale/);
    await g.player.confirm(manual.id);
    assert.equal(g.player.current()!.answers.transfer,undefined);
  } finally {await g.close();}
  for(const mode of ["cancel","abort","close"]){
    const h=await school.open(profile,":memory:",{decide:async()=>{
      await new Promise<void>(resolve=>{release=resolve;});
      return {start:"library",suggestions:[]};
    }});
    const stop=new AbortController();
    const pending=assert.rejects(h.player.propose(input,stop.signal),{name:"AbortError"});
    if(mode==="cancel")h.player.cancel();
    if(mode==="abort")stop.abort();
    if(mode==="close")await h.close();
    await pending;
    release();
    if(mode!=="close")assert.equal(h.player.current(),null);
    await h.close();
  }
});

test("opening preferences require an available stage setting and valid time window",async()=>{
  const {school,profile}=profileCampus(undefined,true);
  const requires={actor:"同桌",id:"future"};
  await assert.rejects(school.open(profile,":memory:",{settings:[requires]}),/gm_setting_missing/);
  await assert.rejects(school.open(profile,":memory:",{preferences:[{...preferences[0],requires}]}),/gm_preference_invalid/);
  await assert.rejects(school.open(profile,":memory:",{preferences:[{...preferences[0],until:"08:00:00"}]}),/gm_preference_invalid/);
  const g=await school.open(profile,":memory:",{preferences:[{...preferences[0],from:"07:00:00",until:"08:00:00"}]});
  try{assert.equal((await g.player.propose(input)).location,"教室");}finally{await g.close();}
});
