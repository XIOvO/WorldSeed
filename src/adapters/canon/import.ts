import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { publishSave, requireFreePath } from "../save-publication.ts";
import { writeKnowledge, type KnowledgePlan } from "./knowledge.ts";
import { codePoints, extractBook } from "./epub.ts";

export interface BookSelection {
  id: string;
  work: string;
  volume: string;
  edition: string;
  language: string;
  role: "original" | "translation";
  file: string;
  chapter: string;
  paths: string[];
  expectedBlocks?: number;
  sha256?: string;
}
export interface CanonPlan {
  books: BookSelection[];
  knowledge?: KnowledgePlan[];
  entities?: {
    id: string; name: string; kind: string;
    aliases: { source: string; name: string }[];
  }[];
}
const schema = `
CREATE TABLE source_document(
  id TEXT PRIMARY KEY, work TEXT NOT NULL, volume TEXT NOT NULL, edition TEXT NOT NULL,
  language TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('original','translation')),
  sha256 TEXT NOT NULL, extractor TEXT NOT NULL, selection TEXT NOT NULL
) STRICT;
CREATE TABLE segment(
  source TEXT REFERENCES source_document(id), locator TEXT NOT NULL, chapter TEXT NOT NULL,
  ordinal INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL,
  ruby TEXT NOT NULL CHECK(json_valid(ruby)),
  PRIMARY KEY(source, locator), UNIQUE(source, ordinal)
) STRICT;
CREATE TABLE entity(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL) STRICT;
CREATE TABLE entity_alias(
  source TEXT REFERENCES source_document(id), name TEXT NOT NULL, entity TEXT REFERENCES entity(id),
  PRIMARY KEY(source, name, entity)
) STRICT;
`;

function label(value: string) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw Error("invalid_label");
  return value;
}

function compile(db: DatabaseSync, plan: CanonPlan, base: string) {
  if (!Array.isArray(plan.books) || !plan.books.length) throw Error("no_books");
  db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;");
  db.exec(schema);
  const source = db.prepare("INSERT INTO source_document VALUES(?,?,?,?,?,?,?,'epub-v1',?)");
  const insert = db.prepare("INSERT INTO segment VALUES(?,?,?,?,?,?,?)");
  const report = plan.books.map(book => {
    const file = label(book.file);
    if (!file.toLowerCase().endsWith(".epub") || !Array.isArray(book.paths)) throw Error("invalid_book");
    const bytes = readFileSync(resolve(base, file));
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (book.sha256 !== undefined && hash !== book.sha256) throw Error("digest_mismatch");
    source.run(label(book.id), label(book.work), label(book.volume), label(book.edition),
      label(book.language), label(book.role), hash, JSON.stringify(book.paths));
    const blocks = extractBook(bytes, book.paths.map(label));
    if (book.expectedBlocks !== undefined && blocks.length !== book.expectedBlocks) throw Error("count_mismatch");
    let readings = 0, blank = 0;
    for (const [index, block] of blocks.entries()) {
      const { locator, text, ruby, kind } = block;
      if (!text.trim()) blank++;
      let end = 0;
      for (const mark of ruby) {
        if (mark.start < end || !codePoints(text, mark.start, mark.end)) throw Error("invalid_range");
        end = mark.end;
        readings++;
      }
      insert.run(book.id, locator, label(book.chapter), index + 1, kind, text, JSON.stringify(ruby));
    }
    const count = db.prepare("SELECT count(*) n FROM segment WHERE source=?").get(book.id)?.n;
    if (count !== blocks.length || count === blank) throw Error("invalid_segments");
    return { id: book.id, sha256: hash, blocks: count, blank, readings };
  });
  const entity = db.prepare("INSERT INTO entity VALUES(?,?,?)");
  const alias = db.prepare("INSERT INTO entity_alias VALUES(?,?,?)");
  for (const item of plan.entities ?? []) {
    entity.run(label(item.id), label(item.name), label(item.kind));
    for (const a of item.aliases) alias.run(label(a.source), label(a.name), item.id);
  }
  const knowledge = plan.knowledge === undefined ? undefined : writeKnowledge(db, plan.knowledge);
  db.exec("COMMIT");
  const integrity = db.prepare("PRAGMA integrity_check").all();
  if (integrity.length !== 1 || integrity[0].integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()) throw Error("invalid_catalog");
  return { ...(knowledge ? { knowledge } : {}), sources: report, entities: db.prepare("SELECT count(*) n FROM entity").get()?.n,
    aliases: db.prepare("SELECT count(*) n FROM entity_alias").get()?.n, integrity: "ok" };
}

/** A release is immutable. Stage beside the destination and publish only a closed database. */
export async function importCanon(plan: CanonPlan, output: string, base = process.cwd()) {
  const target = resolve(output);
  if (!target.endsWith(".sqlite")) throw Error("expected_sqlite");
  requireFreePath(target, "catalog_exists");
  const dir = mkdtempSync(join(dirname(target), ".canon-"));
  const staged = join(dir, "book.sqlite");
  try {
    const db = new DatabaseSync(staged);
    let report;
    try {
      report = compile(db, plan, base);
    } finally {
      db.close(); // rolls back an unfinished transaction
    }
    await publishSave(staged, target, "catalog_exists");
    return report;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
