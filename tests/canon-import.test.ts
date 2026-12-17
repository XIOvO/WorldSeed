import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { strToU8, zipSync } from "fflate";
import { importCanon, type CanonPlan } from "../src/adapters/canon/import.ts";
import { codePoints } from "../src/adapters/canon/epub.ts";

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "canon-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "sample.epub");
  writeFileSync(file, zipSync({
    "META-INF/container.xml": strToU8('<container><rootfiles><rootfile full-path="O/book.opf"/></rootfiles></container>'),
    "O/book.opf": strToU8('<package xmlns="http://www.idpf.org/2007/opf"><manifest>' +
      '<item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/><item id="c" href="c.xhtml"/>' +
      '</manifest><spine><itemref idref="b"/><itemref idref="a"/><itemref idref="c"/></spine></package>'),
    "O/a.xhtml": strToU8("<html><body><p>好</p><p><br/></p></body></html>"),
    "O/b.xhtml": strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body><h2>山</h2>' +
      '<p><ruby><span>𠮷</span><rp>(</rp><rt>よし</rt><rp>)</rp>野<rt>の</rt></ruby>の' +
      '<ruby>雪<rt>ゆき</rt></ruby></p></body></html>'),
    "O/c.xhtml": strToU8("<html><body><p>later</p></body></html>"),
  }));
  const book = { id: "one", work: "demo", volume: "1", edition: "a", role: "original" as const,
    language: "ja", file, chapter: "1", paths: ["O/a.xhtml", "O/b.xhtml"], expectedBlocks: 4 };
  const plan: CanonPlan = { books: [book, { ...book, id: "two", volume: "2" }],
    entities: ["person1", "person2"].map(id => ({ id, kind: "person", name: id,
      aliases: [{ source: "one", name: "𠮷野" }] })) };
  return { dir, file, plan, target: join(dir, "sample.sqlite") };
}

test("canon: explicit selection in spine order, stable per-source locators and code point offsets", async t => {
  const { plan, target, dir } = setup(t);
  const report = await importCanon(plan, target);
  assert.equal(report.sources[0].readings, 3);
  assert.equal(report.sources[0].blank, 1);
  assert.deepEqual(await importCanon(plan, join(dir, "again.sqlite")), report);
  const db = new DatabaseSync(target, { readOnly: true });
  try {
    const rows = db.prepare("SELECT * FROM segment ORDER BY source,ordinal").all();
    assert.equal(rows.length, 8);
    assert.deepEqual(rows.slice(0,4).map(r => r.text), ["山", "𠮷野の雪", "好", "\n"]);
    assert.equal(rows[1].locator, rows[5].locator);
    const marks = JSON.parse(String(rows[1].ruby));
    assert.deepEqual(marks.map((m: {start: number; end: number; reading: string}) =>
      [m.start, m.end, codePoints(String(rows[1].text), m.start, m.end), m.reading]),
      [[0,1,"𠮷","よし"],[1,2,"野","の"],[3,4,"雪","ゆき"]]);
    // Two possible owners, no inferred identity and no alias carried over to volume two.
    const hits = db.prepare("SELECT s.source,a.entity FROM segment s JOIN entity_alias a ON a.source=s.source AND instr(s.text,a.name)>0").all();
    assert.deepEqual(hits.map(h => h.source), ["one","one"]);
    assert.equal(new Set(hits.map(h => h.entity)).size, 2);
  } finally { db.close(); }
});

test("canon: a bad second source, invalid link or damaged archive never publishes a partial catalog", async t => {
  const { plan, target, dir, file } = setup(t);
  await importCanon(plan, target);
  const before = readFileSync(target);
  await assert.rejects(importCanon(plan, target), /catalog_exists/);
  const next = join(dir, "next.sqlite");
  for (const change of [{ expectedBlocks: 5 }, { sha256: "bad" }, { paths: ["O/missing.xhtml"] },
    { paths: ["O/a.xhtml", "O/a.xhtml"] }, { id: "one" }]) {
    await assert.rejects(importCanon({ ...plan, books: [plan.books[0], { ...plan.books[1], ...change }] }, next));
  }
  const bad = structuredClone(plan);
  bad.entities![0].aliases[0].source = "absent";
  await assert.rejects(importCanon(bad, next), /FOREIGN KEY/);
  writeFileSync(file, "not an epub");
  await assert.rejects(importCanon(plan, next));
  assert.deepEqual(readFileSync(target), before);
  assert.deepEqual(readdirSync(dir).sort(), ["sample.epub","sample.sqlite"]);
});
