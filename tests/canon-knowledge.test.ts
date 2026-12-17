import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { strToU8, zipSync } from "fflate";
import { importCanon, type CanonPlan } from "../src/adapters/canon/import.ts";
import type { KnowledgePlan } from "../src/adapters/canon/knowledge.ts";
import { previewKnowledge, type Preview } from "../src/adapters/canon/preview.ts";

const digest = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
const block = (n: number) => "page.xhtml#block=" + n;

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "knowledge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "book.epub");
  const zip = zipSync({
    "META-INF/container.xml": strToU8('<container><rootfile full-path="book.opf"/></container>'),
    "book.opf": strToU8('<package><manifest><item id="p" href="page.xhtml"/></manifest>' +
      '<spine><itemref idref="p"/></spine></package>'),
    "page.xhtml": strToU8("<html><body><p><ruby>駅<rt>えき</rt></ruby></p><p>出发！</p>" +
      "<p>没说出口</p><p>后来才讲起</p><p/></body></html>"),
  });
  writeFileSync(file, zip);
  const book = { id: "s", work: "demo", chapter: "1", volume: "1", edition: "1",
    language: "ja", role: "original" as const, file, sha256: digest(zip), paths: ["page.xhtml"] };
  const base = { id: "station", subject: "a", predicate: "arrives", kind: "setting" as const,
    scope: "public" as const, summary: "arrival", review: "verified" as const,
    evidence: [{ ref: 10, role: "support" as const }] };
  const speech = { id: "a1", actor: "a", target: "b", event: "e", mode: "speech" as const, ref: block(2),
    style: "short", review: "verified" as const };
  const pack: KnowledgePlan = {
    source: "s", sha256: book.sha256, route: "main",
    legacy: [{ line: 10, locator: block(1), digest: digest("駅えき") }], outsideLines: [40],
    facts: [
      base, { ...base, id: "thought", kind: "perspective", attributedTo: "a", scope: "private",
        evidence: [{ ref: block(3), role: "support" }] },
      { ...base, id: "said", kind: "claim", attributedTo: "b", scope: "scene",
        evidence: [{ ref: block(2), role: "report" }, { ref: block(4), role: "support" }] },
      { ...base, id: "unresolved", evidence: [...base.evidence, { ref: 40, role: "report" }] },
      { ...base, id: "guess", review: "auto" },
      { ...base, id: "disputed", evidence: [...base.evidence, { ref: block(2), role: "contradiction" }] },
    ],
    events: [
      { id: "e", title: "meeting", relation: "origin", participants: ["a","b"],
        evidence: [{ ref: 10, role: "body" }, { ref: block(4), role: "recap" }] },
      { id: "f", title: "later", anchor: "e", relation: "later", participants: ["a"],
        evidence: [{ ref: block(3), role: "body" }] },
      { id: "g", title: "tomorrow", anchor: "f", relation: "next_day", participants: ["a"],
        evidence: [{ ref: block(4), role: "body" }, { ref: block(4), role: "time" }] },
    ],
    samples: [speech, { ...speech, id: "b1", actor: "b", target: "a" },
      { ...speech, id: "a2", ref: block(3), mode: "mind" },
      { ...speech, id: "a3", ref: block(4), review: "raw" }],
  };
  const branch = structuredClone(pack);
  branch.source = "alt";
  branch.route = "alternate";
  branch.facts[0].summary = "other route";
  const plan: CanonPlan = { books: [book, { ...book, id: "alt" }, { ...book, id: "zh", role: "translation" }],
    entities: ["a","b","c"].map(id => ({ id, kind: "person", name: id, aliases: [] })),
    knowledge: [pack, branch] };
  return { dir, plan, pack, output: join(dir, "out.sqlite") };
}

test("chapter selection keeps routes, recalls, relative dates and joint lines separate", async t => {
  const { plan, output } = fixture(t);
  const report = await importCanon(plan, output);
  assert.deepEqual(report.knowledge?.[0], { source: "s", mapped: 1, facts: 5, deferred: ["unresolved"], events: 3, samples: 4 });
  const db = new DatabaseSync(output, { readOnly: true });
  try {
    const column = (sql: string) => db.prepare(sql).all().map(r => Object.values(r)[0]);
    assert.deepEqual(column("SELECT days FROM canon_event WHERE source='s' ORDER BY id"), [null,null,1]);
    assert.deepEqual(column("SELECT role FROM event_evidence WHERE source='s' AND event_id='e' ORDER BY locator"), ["body","recap"]);
    assert.deepEqual(column("SELECT actor FROM corpus_sample WHERE source='s' AND mode='speech' AND locator LIKE '%=2' ORDER BY actor"), ["a","b"]);
    assert.deepEqual(column("SELECT id FROM fact WHERE source='zh' OR id='unresolved'"), []);
    assert.deepEqual(column("SELECT line FROM pending_fact WHERE source='s'"), [40]);
  } finally { db.close(); }
});

test("preview requires grants, full disclosure, ownership and verified speech to the right listener", async t => {
  const { plan, pack, output } = fixture(t);
  await importCanon(plan, output);
  const db = new DatabaseSync(output, { readOnly: true });
  try {
    const view: Preview = { source: "s", route: "main", actor: "a", target: "b", through: block(4),
      grants: pack.facts.map(f => ({ source:"s", actor:"a", fact:f.id })) };
    const read = (changes: Partial<Preview>) => previewKnowledge(db, { ...view, ...changes });
    assert.deepEqual(read({ through: block(1) }).styles, []);
    assert.deepEqual(read({ through: block(3) }).facts.map(f=>f.id), ["station","thought"]);
    assert.deepEqual(read({}).facts.map(f=>f.id), ["said","station","thought"]);
    assert.deepEqual(read({}).styles.map(s=>s.id), ["a1"]);
    assert.deepEqual(read({ target:"c" }).styles, []);
    assert.deepEqual(read({ actor:"b" }).facts, []);
    assert.deepEqual(read({ actor:"b", grants:[{ source:"s", actor:"b", fact:"thought" }] }).facts, []);
    assert.deepEqual(read({ source:"alt", route:"alternate" }).facts, []);
    assert.throws(() => read({ source:"alt" }), /invalid_preview/);
    assert.throws(() => read({ actor:"unknown" }), /invalid_preview/);
    assert.throws(() => read({ through:"outside" }), /invalid_preview/);
  } finally { db.close(); }
});

test("invalid annotations roll back and leave no partial publication", async t => {
  const { dir, plan, pack, output } = fixture(t);
  for (const change of [
    (p: KnowledgePlan) => { p.legacy![0].digest = "changed"; },
    (p: KnowledgePlan) => { p.sha256 = "different"; },
    (p: KnowledgePlan) => { p.source = "zh"; },
    (p: KnowledgePlan) => { p.facts[0].evidence[0].ref = 99; },
    (p: KnowledgePlan) => { p.facts[0].evidence[0].ref = block(5); },
    (p: KnowledgePlan) => { p.facts[0].evidence[0].role = "report"; },
    (p: KnowledgePlan) => { p.facts[1].scope = "public"; },
    (p: KnowledgePlan) => { p.events[1].anchor = "f"; },
    (p: KnowledgePlan) => { p.events[1].anchor = "missing"; },
    (p: KnowledgePlan) => { p.events[1].evidence[0].role = "recap"; },
    (p: KnowledgePlan) => { p.samples[0].actor = "c"; },
    (p: KnowledgePlan) => { p.samples[0].target = "c"; },
  ]) {
    const bad = structuredClone(pack);
    change(bad);
    await assert.rejects(importCanon({ ...plan, knowledge: [bad] }, output));
    assert.deepEqual(readdirSync(dir), ["book.epub"]);
  }
});
