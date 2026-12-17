import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { importCanon } from "../src/adapters/canon/import.ts";
import { publishBilingual, textDigest } from "../src/adapters/canon/bilingual.ts";
import { composeCanonScene, selectCanonOpening } from "../src/adapters/canon/runtime.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { CANON_CONTEXT } from "../src/plugins/canon-context/index.ts";
import { cognitionRetrieval, japaneseCognitionRetrieval } from "../src/plugins/cognition-retrieval/index.ts";
import { COGNITION_RETRIEVAL_V1, type CognitionRetrievalV1 } from "../src/sdk/services/cognition-retrieval.ts";
import { COMMISSION_BOARD_V1, type CommissionBoardV1 } from "../src/sdk/services/commission.ts";
import { CONTEXT_V1, type ContextSourceV1 } from "../src/sdk/services/context.ts";
import type { WorldProfile } from "../src/sdk/index.ts";
import { boot } from "../src/host/boot.ts";
import { harness, arrive, received } from "./canon-runtime-fixture.ts";

async function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(),"can-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const canon = join(dir,"book.sqlite"), edition=join(dir,"edition");
  const file = join(dir,"story.epub");
  const bytes = zipSync({
    "META-INF/container.xml":strToU8('<container><rootfile full-path="book.opf"/></container>'),
    "book.opf":strToU8('<package><manifest><item id="p" href="p.xhtml"/></manifest><spine><itemref idref="p"/></spine></package>'),
    "p.xhtml":strToU8("<html><body><p>station</p><p>future-secret</p></body></html>"),
  });
  writeFileSync(file,bytes);
  const book={id:"native",work:"harbour",role:"original" as const,volume:"1",edition:"one",language:"ja",file,paths:["p.xhtml"],chapter:"1"};
  const start="p.xhtml#block=1", end="p.xhtml#block=2";
  const support=[{ref:start,role:"support" as const}];
  await importCanon({books:[book,{...book,id:"translation",role:"translation",language:"zh"}],
    entities:["a","b","room"].map(id=>({id,kind:id==="room"?"place":"person",name:id,aliases:[]})),
    knowledge:[{source:book.id,sha256:textDigest(bytes),route:"main",samples:[],facts:[
      {id:"public",subject:"room",predicate:"use",kind:"setting",scope:"public",summary:"approved-setting",review:"verified",evidence:support},
      {id:"private",subject:"b",predicate:"secret",kind:"perspective",scope:"private",attributedTo:"b",summary:"private-secret",review:"verified",evidence:support},
      {id:"future",subject:"room",predicate:"new",kind:"setting",scope:"public",summary:"future-secret",review:"verified",evidence:[{ref:end,role:"support"}]},
    ],events:[{id:"task",title:"gm-only",relation:"origin",location:"room",participants:["a","b"],evidence:[{ref:end,role:"body"}]}]}]},canon);
  const h=harness("harbour","a","b","task","public");
  publishBilingual(canon,edition,h.base,{canonDigest:textDigest(readFileSync(canon)),original:"native",translation:"translation",
    route:"main",actor:"a",alignments:[{id:"first",original:[start],translation:[start],review:"verified"}],glossary:[],
    snapshots:[false,true].map(late=>({
      scenario:late?"later":"earlier",stage:late?"after":"before",version:1,revision:1,
      through:late?end:start,startAt:late?"2025-04-08T16:45:00":"2025-04-08T16:00:00",
      knownFacts:["public"],sources:[{id:"s",kind:"fact",ref:"public"}],references:[],social:[],
      entries:[{id:"identity",version:1,kind:"identity",section:"self-model",sourceIds:["s"],text:late?"late-actor":"early-actor"}],
    }))});
  const files={canon,cif:join(edition,"actors.cif.sqlite")};
  const selected=selectCanonOpening(edition,"earlier"),late=selectCanonOpening(edition,"later");
  const compose=()=>composeCanonScene(h.base,files,selected,h.scene);
  return { ...h,files,selected,late,compose,save:join(dir,"save.sqlite") };
}

test("arrival opens a candidate once, observes the actual audience, and recovers without replay",async t=>{
  const h=await setup(t);
  const {profile,candidate}=h.compose();
  assert.equal(candidate?.title,"gm-only");
  const before=readFileSync(h.files.canon);
  let game=await openPlayerWorld(profile,h.save);
  try {
    await game.opening!.confirm({name:"Guest"});
    assert.equal(h.offers.length,0);
    assert.deepEqual((await arrive(game)).errors,[]);
    assert.equal(h.offers.length,1);
    assert.equal(received(game,"a"),1);
    assert.equal(received(game,"other"),0);
    assert.match(h.offers[0],/show a visitor/);
    assert.doesNotMatch(h.offers[0],/early-actor|approved-setting|future-secret|gm-only/);
    const provider=game.host.service<ContextSourceV1>(CANON_CONTEXT)!;
    assert.deepEqual(provider.read({scope:"public"}),[]);
    assert.deepEqual(provider.read({scope:"actor",actorId:"other",visibleCharacterIds:["a","other"],playerText:"",location:"room"}),[]);
    assert.equal(game.host.service<CommissionBoardV1>(COMMISSION_BOARD_V1)!.known(),null);
    await game.speak("hello",["a"]);
    const prompt=h.prompts.at(-1)!;
    assert.match(prompt,/early-actor/);
    assert.match(prompt,/approved-setting/);
    assert.match(prompt,/actual-request/);
    assert.doesNotMatch(prompt,/gm-only|private-secret|future-secret|late-actor|show a visitor/);
    await game.close();
    game=await openPlayerWorld(h.compose().profile,h.save);
    await game.catchUp();
    await game.speak("again",["a"]);
    assert.match(h.prompts.at(-1)!,/actual-request/);
    assert.equal(h.offers.length,1);
    assert.equal(game.host.history().filter(e=>e.type==="commission.received").length,1);
    assert.equal(received(game,"a"),1);
    assert.deepEqual(readFileSync(h.files.canon),before);
  } finally { await game.close(); }
});

test("late arrival, no arrival and refusal cannot manufacture memories or leak a private reason",async t=>{
  const h=await setup(t);
  for(const mode of ["late","decline"]) {
    h.choice.decline=mode==="decline";
    const game=await openPlayerWorld(h.compose().profile);
    try {
      await game.opening!.confirm({name:"visitor"});
      if(mode==="late") await game.explicit({id:"time.wait",args:{seconds:"601"}});
      assert.equal(h.offers.length,0);
      await arrive(game);
      const expected=mode==="late"?"story.expired":"commission.declined";
      assert(game.host.history().some(e=>e.type===expected));
      assert.equal(received(game,"a"),0);
      await game.speak("hello",["a"]);
      assert.doesNotMatch(h.prompts.at(-1)!,/actual-request|private-reason|future-secret|gm-only/);
    } finally { await game.close(); }
  }
});

test("wrong routes, actors, permissions, expired chapters and incompatible releases fail closed",async t=>{
  const h=await setup(t);
  for(const change of [{digest:"bad"},{route:"unknown"},{source:"translation"},{actor:"b"},
    {pin:{...h.selected.pin,digest:"bad"}}])
    assert.throws(()=>composeCanonScene(h.base,h.files,{...h.selected,...change},h.scene));
  for(const id of ["future","private","missing"])
    assert.throws(()=>composeCanonScene(h.base,h.files,h.selected,{...h.scene,settings:[id]}),/canon_setting_unavailable/);
  assert.throws(()=>composeCanonScene(h.base,h.files,h.late,h.scene),/canon_event_unavailable/);
  const late=composeCanonScene(h.base,h.files,h.late,{...h.scene,offer:undefined});
  const game=await openPlayerWorld(late.profile,h.save);
  try {
    await game.opening!.confirm({name:"Guest"});
    await arrive(game);
    await game.speak("hello",["a"]);
    assert.match(h.prompts.at(-1)!,/late-actor/);
    assert.equal(h.offers.length,0);
  } finally { await game.close(); }
  const saved=readFileSync(h.save);
  await assert.rejects(openPlayerWorld(h.compose().profile,h.save));
  assert.deepEqual(readFileSync(h.save),saved);
  const restored=await openPlayerWorld(late.profile,h.save);
  await restored.close();
});

test("context service can be replaced cold; no canon dependency for the base world",async t=>{
  const h=await setup(t);
  const plain=await boot(h.base);
  assert.equal(plain.service(CANON_CONTEXT),undefined);
  assert(plain.service(CONTEXT_V1));
  await plain.close();
  const profile=h.compose().profile;
  const alternative: WorldProfile={...profile,plugins:profile.plugins.map(p=>p.module.id!=="canon-context"?p:{
    ...p,module:{...p.module,version:"1.0.1",apply(ctx){ctx.provide(CANON_CONTEXT,{read:()=>[]} satisfies ContextSourceV1);}}})};
  const game=await openPlayerWorld(alternative);
  try {
    await game.opening!.confirm({name:"Guest"});
    await arrive(game);
    await game.speak("hello",["a"]);
    assert.match(h.prompts.at(-1)!,/early-actor/);
    assert.doesNotMatch(h.prompts.at(-1)!,/approved-setting|actual-request/);
  } finally {await game.close();}
});

test("opt-in Japanese token boundaries recover a mixed class label without changing the legacy ranker",async()=>{
  for(const module of [cognitionRetrieval,japaneseCognitionRetrieval]) {
    const host=await boot({id:"rank",plugins:[{module,config:null}]});
    try {
      const query={actorId:"a",visibleCharacterIds:["a"],playerText:"二年Ｆ組",location:"hall"};
      const hits=host.service<CognitionRetrievalV1>(COGNITION_RETRIEVAL_V1)!.rank(query,
        [{id:"class",text:"私は二年F組の生徒。",kind:"epistemic"}],1);
      assert.equal(hits.length,Number(module===japaneseCognitionRetrieval));
    } finally {await host.close();}
  }
});
