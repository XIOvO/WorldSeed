import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { importCanon } from "../src/adapters/canon/import.ts";
import { publishBilingual, readEdition, readAlignment, textDigest,
  type BilingualPlan, type ActorDraft } from "../src/adapters/canon/bilingual.ts";
import { withCifCatalog } from "../src/adapters/cif-catalog.ts";
import { boundedIdentityCif } from "../src/plugins/character-cif/evolution.ts";
import { activityClock } from "../src/plugins/world-clock/index.ts";
import type { WorldProfile } from "../src/sdk/index.ts";

const path = (n: number) => "page.xhtml#block=" + n;
const base: WorldProfile = { id: "island", plugins: [
  { module: activityClock, config: { date: "2025-03-11", secondOfDay: 0 } },
  { module: boundedIdentityCif, config: { actors: [{ actorId: "a", sources: [{ id: "s", kind: "prior-setting" }],
    entries: [{ id: "self", kind: "identity", section: "self-model", text: "原案", sourceIds: ["s"], version: 1 }] }] } },
] };
async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(),"dual-"));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const file = (name: string) => join(root,name);
  const canon = file("canon.sqlite");
  function book(language: string, role: "original" | "translation", paragraphs: string[]) {
    const bytes = zipSync({
      "META-INF/container.xml": strToU8('<container><rootfile full-path="book.opf"/></container>'),
      "book.opf": strToU8('<package><manifest><item id="p" href="page.xhtml"/></manifest>' +
        '<spine><itemref idref="p"/></spine></package>'),
      "page.xhtml": strToU8("<html><body>"+paragraphs.map(p=>"<p>"+p+"</p>").join("")+"</body></html>"),
    });
    const epub = file(language+".epub");
    writeFileSync(epub,bytes);
    return { id:language, language, role, work:base.id, volume:"1", chapter:"1", edition:"first",
      paths:["page.xhtml"], file:epub, sha256:textDigest(bytes) };
  }
  const ja = book("ja","original",["港の案内人だ。","船が来た。","秘密だ。"]);
  const zh = book("zh","translation",["我是向导。","在港口工作。","船到了。","秘密。"]);
  await importCanon({ books:[ja,zh], entities:["a","b"].map(id=>({id,kind:"person",name:id,aliases:[]})),
    knowledge:[{source:"ja",route:"main",sha256:ja.sha256,events:[
      { id:"visit", title:"harbour", participants:["a","b"], relation:"origin", evidence:[{ref:path(1),role:"body"}] }],
      samples:[{id:"said",actor:"a",target:"b",mode:"speech",event:"visit",ref:path(2),style:"short",review:"verified"}],
      facts:[
        {id:"job",kind:"setting",subject:"a",predicate:"career",summary:"guide",scope:"public",review:"verified",
          evidence:[{ref:path(1),role:"support"}]},
        {id:"private",kind:"perspective",attributedTo:"b",subject:"b",predicate:"secret",summary:"hidden",scope:"private",
          review:"verified",evidence:[{ref:path(3),role:"support"}]},
      ] }] },canon);
  const first: ActorDraft = { scenario:"first",stage:"early",startAt:"2025-03-11T08:00:00",version:1,revision:1,
    through:path(1),knownFacts:["job"],sources:[{id:"s",kind:"fact",ref:"job"}],
    entries:[{id:"self",kind:"identity",section:"self-model",version:1,sourceIds:["s"],text:"案内人だ。",
      translation:{text:"我是向导。",basedOn:textDigest("案内人だ。"),revision:1,review:"verified"}}],
    references:[],social:[] };
  const second = structuredClone(first);
  Object.assign(second,{scenario:"second",stage:"late",startAt:"2025-03-12T09:00:00",through:path(3)});
  second.sources.push({id:"arrival",kind:"speech",ref:"said"});
  second.references.push({id:"style",text:"短く告げる。",kind:"expressive-style",basis:"inferred",use:"actor",
    sourceIds:["arrival"],cues:[],translation:{text:"简短报信。",basedOn:textDigest("短く告げる。"),revision:1,review:"draft"}});
  const plan: BilingualPlan = { canonDigest:textDigest(readFileSync(canon)),actor:"a",route:"main",original:"ja",
    translation:"zh",snapshots:[first,second],
    alignments:[{id:"port",original:[path(1)],translation:[path(1),path(2)],review:"verified"},
      {id:"ship",original:[path(2)],translation:[path(3)],review:"verified"}],
    glossary:[{id:"harbour",group:"port",original:"港",reading:"みなと",preferred:"海港",attested:"港口"}] };
  const build = (name:string, draft = plan) => publishBilingual(canon,file(name),base,draft);
  return {root,file,canon,plan,build};
}

test("editor traces a bilingual item to its ordered chapter evidence and loads two pinned stages", async t => {
  const {file,canon,build} = await fixture(t);
  const pins = build("out");
  const catalog = file("out/actors.cif.sqlite");
  const [early,late] = pins.map(pin=>withCifCatalog(base,catalog,pin));
  assert.equal(JSON.stringify(early.plugins).includes("短く告げる"),false);
  assert.match(JSON.stringify(late.plugins),/短く告げる/);
  assert.doesNotMatch(JSON.stringify(late.plugins),/向导|报信|海港|港口/);
  const first = readEdition(file("out"),"first");
  assert.equal(first[0].display,"我是向导。");
  assert.equal(first[0].evidence[0].group_id,"port");
  const group = readAlignment(file("out"),canon,"port");
  assert.deepEqual(group.translation.map(r=>r.text),["我是向导。","在港口工作。"]);
  assert.equal(group.original[0].text,"港の案内人だ。");
  const style = readEdition(file("out"),"second")[1];
  assert.equal(style.status,"draft");
  assert.equal(style.display,style.text);
  assert.throws(()=>readAlignment(file("out"),catalog,"port"),/alignment_source_mismatch/);
  assert.throws(()=>build("out"),/edition_exists/);
});

test("translation-only edits preserve pins; outdated or missing translations fall back to native text", async t => {
  const {file,build,plan} = await fixture(t);
  const pins=build("old");
  const item=plan.snapshots[0].entries[0];
  item.translation!.text="我是这里的向导。";
  item.translation!.revision++;
  assert.deepEqual(build("polish"),pins);
  assert.equal(readEdition(file("old"),"first")[0].display,"我是向导。");
  assert.equal(readEdition(file("polish"),"first")[0].display,"我是这里的向导。");
  item.text="港の案内をしている。";
  plan.snapshots[0].revision++;
  plan.snapshots[0].version++;
  const changed=build("changed");
  assert.notEqual(changed[0].digest,pins[0].digest);
  assert.deepEqual(changed[1],pins[1]);
  const stale=readEdition(file("changed"),"first")[0];
  assert.equal(stale.status,"stale");
  assert.equal(stale.display,item.text);
  delete item.translation;
  assert.deepEqual(build("missing"),changed);
  assert.equal(readEdition(file("missing"),"first")[0].status,"missing");
  assert.equal(readEdition(file("missing"),"first")[0].display,item.text);
});

test("wrong sources, private facts, bad alignments and future evidence cannot publish either file", async t => {
  const {root,plan,build} = await fixture(t);
  const before=readdirSync(root);
  const changes: [(p:BilingualPlan)=>void,RegExp][] = [
    [p=>p.route="branch",/bilingual_source_mismatch/],
    [p=>p.canonDigest="other",/invalid_edition/],
    [p=>p.translation="ja",/bilingual_source_mismatch/],
    [p=>p.alignments[0].translation.reverse(),/alignment_mismatch/],
    [p=>p.glossary[0].attested="伪造",/glossary_mismatch/],
    [p=>p.snapshots[1].knownFacts.push("private"),/invalid_fact_grants/],
    [p=>p.snapshots[1].knownFacts=[],/unapproved_cif_evidence/],
    [p=>p.snapshots[1].sources[0].ref="private",/unapproved_cif_evidence/],
    [p=>p.snapshots[1].through=path(1),/unaligned_or_future_evidence/],
    [p=>p.alignments[1].review="raw",/unaligned_or_future_evidence/],
    [p=>p.snapshots[1].sources[1].ref="unknown",/unapproved_cif_evidence/],
    [p=>p.snapshots[1].entries[0].translation!.revision=0,/invalid_translation/],
    [p=>p.snapshots[1].stage="early",/cif_profile_revision_conflict/],
  ];
  for(const [change,expected] of changes) {
    const bad=structuredClone(plan);
    change(bad);
    assert.throws(()=>build("bad",bad),expected);
    assert.deepEqual(readdirSync(root),before);
  }
});
