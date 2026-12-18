import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { profileCampus } from "../src/profile-demo.ts";
import { boot } from "../src/host/boot.ts";
import { schoolProfile, type ProfileInput } from "../src/adapters/player-profile.ts";
import { OPENING_STORY_FACTS } from "../src/plugins/opening/story-facts.ts";
import type { StoryFactsV1 } from "../src/sdk/services/story.ts";
import { OPENING_GRANTS_V1, type OpeningGrantsV1 } from "../src/sdk/services/character-activation.ts";
import { COGNITION_CHECK_V4, type EventCognitionCheck } from "../src/sdk/services/event-consumers.ts";

const draft:ProfileInput={personal:{name:"新生甲",biography:"我和小林从小认识。家里计划转学。"},start:"classroom"};
const transfer="転入する予定", family="家族には付き合い";

test("optional linked questions follow actual selections, not the biography or a presumed family tie",async()=>{
  const {school,profile}=profileCampus(undefined,true);
  const g=await school.open(profile);
  try {
    const p=g.player.preview(draft);
    assert.deepEqual(p.prompts.map(q=>q.id),["transfer","visits"]);
    assert.equal(p.related?.selection.relation,"unknown");
    assert.deepEqual(p.audience.find(a=>a.actor==="管理员")!.grants,[]);
    assert.equal(Object.hasOwn(p.answers,"transfer"),false);
    assert.equal(Object.hasOwn(p.answers,"visits"),false);
    const secondary=g.player.preview({...draft,decisions:{librarian:{relation:"stranger"}}});
    assert.equal(secondary.related?.selection.relation,"stranger");
    assert.deepEqual(secondary.audience.find(a=>a.actor==="管理员")!.grants[0].fields,[]);
    const independent=g.player.preview({...draft,decisions:{relationship:{relation:"stranger"},librarian:{relation:"old-friend"}}});
    assert.equal(independent.related,undefined);
    assert.deepEqual(independent.prompts.map(q=>q.id),["transfer"]);
    assert.equal(independent.answers.librarian,"old-friend");
    await assert.rejects(g.player.confirm(p.id),/profile_preview_stale/);
    await g.player.confirm(independent.id);
    assert.deepEqual(g.player.current()!.answers,independent.answers);
  } finally {await g.close();}
});

test("hidden children, mismatched recipients, cycles and unknown inputs are rejected without committing",async()=>{
  const {school,profile}=profileCampus(undefined,true);
  const g=await school.open(profile);
  try {
    const history=g.host.history();
    const p=g.player.preview({...draft,followUps:{transfer:"yes",notice:"yes"}});
    assert.throws(()=>g.player.preview({...draft,followUps:{transfer:"no",notice:"yes"}}),/opening_answers_invalid/);
    await assert.rejects(g.player.confirm(p.id),/profile_preview_stale/);
    assert.throws(()=>g.player.preview({...draft,followUps:{"visits-known":"no"}}),/opening_answers_invalid/);
    assert.throws(()=>g.player.preview({...draft,decisions:{relationship:{relation:"unknown"}},followUps:{visits:"yes"}}));
    assert.throws(()=>g.player.preview({...draft,followUps:{unexpected:"yes"}}),/profile_question_invalid/);
    assert.throws(()=>g.opening!.preview({...p.answers,transfer:"no"}),/opening_answers_invalid/);
    assert.deepEqual(g.host.history(),history);
    assert.equal(g.player.current(),null);
  } finally {await g.close();}
  assert.throws(()=>schoolProfile([],[],{childhood:"a",sister:"b"}),/profile_link_invalid/);
  for (const invalid of ["actor","stranger","cycle","duplicate"]) {
    const {profile}=profileCampus(undefined,true);
    const config=profile.plugins.find(p=>p.module.id==="world-opening")!.config as {
      questions:{id:string;when:Record<string,string>;grant:{actor:string}}[]};
    if(invalid==="actor") config.questions[3].grant.actor="班长";
    if(invalid==="stranger") config.questions[3].when.relationship="stranger";
    if(invalid==="cycle") config.questions[0].when={notice:"yes"};
    if(invalid==="duplicate") config.questions[0].id="name";
    await assert.rejects(boot(profile),/opening_config_invalid/);
  }
});

test("world facts stay independent of personal awareness across all four disclosure combinations",async()=>{
  const {school,profile}=profileCampus(undefined,true);
  for (const mask of [0,1,2,3]) {
    const g=await school.open(profile);
    try {
      const facts=g.host.service<StoryFactsV1>(OPENING_STORY_FACTS)!;
      const p=g.player.preview({...draft,followUps:{transfer:"yes",visits:"yes",notice:mask&1?"yes":"no",
        "visits-known":mask&2?"yes":"no"},decisions:{librarian:{relation:"old-friend"}}});
      assert.equal(facts.occurredAt("transfer-planned"),null);
      assert.equal(facts.occurredAt("family-visits"),null);
      assert.equal(p.prompts.length,4);
      await g.player.confirm(p.id);
      for(const id of ["transfer-planned","family-visits"]) assert.equal(facts.occurredAt(id),"2025-04-08T08:00:00");
      for(const row of p.audience){
        const grants=g.host.service<OpeningGrantsV1>(OPENING_GRANTS_V1)!.read(row.actor);
        assert.deepEqual(grants,row.grants);
        const text=JSON.stringify(grants);
        assert.equal(text.includes(transfer),row.actor==="同桌" && !!(mask&1));
        assert.equal(text.includes(family),row.actor==="同桌" && !!(mask&2));
        assert.equal(text.includes("新生甲"),row.actor!=="班长");
        assert.doesNotMatch(text,/家里计划转学/);
      }
      assert.deepEqual(g.phone!.contacts(),[]);
    } finally {await g.close();}
  }
});

test("declined, unknown and disabled links never create positive story facts or disclosures",async()=>{
  for (const mode of ["declined","unknown","disabled"]) {
    const {school,profile}=profileCampus(undefined,mode!=="disabled");
    const g=await school.open(profile);
    try {
      if(mode==="disabled") assert.throws(()=>g.player.preview({...draft,followUps:{transfer:"yes"}}));
      const p=g.player.preview(mode==="declined"?{...draft,followUps:{transfer:"no",visits:"no"}}:draft);
      if(mode==="disabled"){assert.deepEqual(p.prompts,[]);assert.equal(p.related,undefined);}
      await g.player.confirm(p.id);
      assert.equal(g.player.current()!.answers.transfer,mode==="declined"?"no":undefined);
      const facts=g.host.service<StoryFactsV1>(OPENING_STORY_FACTS)!;
      for(const id of ["transfer-planned","family-visits"]) assert.equal(facts.occurredAt(id),null);
      assert.doesNotMatch(JSON.stringify(p.audience),/転入する予定|家族には付き合い/);
    } finally {await g.close();}
  }
});

test("approved facts reach first activation and subsequent decisions once, even after SQLite reopen",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"links-"));
  const file=join(dir,"test.sqlite");
  const prompts:string[]=[];
  const {school,profile}=profileCampus((_,prompt)=>prompts.push(prompt),true);
  let g=await school.open(profile,file);
  try {
    const p=g.player.preview({...draft,followUps:{transfer:"yes",notice:"yes",visits:"yes","visits-known":"no"},
      decisions:{relationship:{relation:"childhood",shared:"以前一起读书"},librarian:{relation:"old-friend",shared:"只给姐姐"}}});
    await g.player.confirm(p.id);
    for(let i=0;i<2;i++){
      if(i){await g.close();g=await school.open(profile,file);await g.catchUp();}
      assert.deepEqual(g.player.current()!.answers,p.answers);
      assert.ok(g.host.service<StoryFactsV1>(OPENING_STORY_FACTS)!.occurredAt("family-visits"));
      await g.speak("你好",["同桌"]);
      const model=g.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.read("同桌").find(row=>row.id==="social-player")!;
      for(const text of [model.text,prompts.at(-1)!]){
        assert.match(text,/以前一起读书/);
        assert.match(text,/転入する予定/);
        assert.doesNotMatch(text,/只给姐姐|家里计划转学|家族には付き合い/);
      }
    }
    for(const type of ["opening.confirmed","cognition.initialized"])
      assert.equal(g.host.history().filter(e=>e.type===type).length,1);
  } finally {await g.close();rmSync(dir,{force:true,recursive:true});}
});
