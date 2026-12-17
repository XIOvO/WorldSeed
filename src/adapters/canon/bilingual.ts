import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { object, type WorldProfile } from "../../sdk/index.ts";
import type { Actor, Entry } from "../../plugins/character-cif/index.ts";
import type { Cif04Profile } from "../../plugins/character-cif/profile04.ts";
import { publishCifCatalog, withCifCatalog } from "../cif-catalog.ts";
import { previewKnowledge } from "./preview.ts";

export const textDigest = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
type Bilingual<T> = T & {
  translation?: { text: string; basedOn: string; revision: number; review: "draft" | "verified" };
};
export interface ActorDraft {
  scenario: string; startAt: string; version: number; stage: string; revision: number; through: string;
  knownFacts: string[]; // scenario authorizations, independent of the citations attached to items
  sources: { id: string; kind: "fact" | "speech"; ref: string }[];
  entries: Bilingual<Entry>[];
  references: Bilingual<Cif04Profile["references"][number]>[];
  social: Cif04Profile["social"];
}
export interface BilingualPlan {
  canonDigest: string; route: string; original: string; translation: string; actor: string;
  alignments: { id: string; original: string[]; translation: string[]; review: "verified" | "raw" }[];
  glossary: { id: string; entity?: string; original: string; reading?: string;
    preferred: string; attested: string; group: string }[];
  snapshots: ActorDraft[];
}

function label(s: string) {
  if (typeof s !== "string" || !s.trim() || s.includes("\0")) throw Error("invalid_editor_text");
  return s;
}

function writeAlignment(db: DatabaseSync, canon: DatabaseSync, plan: BilingualPlan, world: string) {
  const { original, translation, route } = plan;
  const book = canon.prepare("SELECT * FROM source_document WHERE id=?");
  const a = book.get(original), b = book.get(translation);
  if (!a || !b || a.role !== "original" || b.role !== "translation" || a.language === b.language ||
      a.work !== world || b.work !== world || a.volume !== b.volume ||
      !canon.prepare("SELECT 1 FROM knowledge_source WHERE source=? AND route=?").get(original, route) ||
      !canon.prepare("SELECT 1 FROM entity WHERE id=? AND kind='person'").get(plan.actor))
    throw Error("bilingual_source_mismatch");
  db.prepare("INSERT INTO edition VALUES(?,?,?,?,?,?,?)")
    .run(world, plan.canonDigest, route, original, translation, a.language, b.language);

  const segment = canon.prepare("SELECT chapter,ordinal,text FROM segment WHERE source=? AND locator=?");
  const add = db.prepare("INSERT INTO alignment_part VALUES(?,?,?,?,?)");
  const groups = new Map<string, { native: string[]; translated: string[] }>();
  for (const g of plan.alignments) {
    db.prepare("INSERT INTO alignment VALUES(?,?)").run(label(g.id), g.review);
    let chapter: string | undefined;
    function side(source: string, locators: string[]) {
      if (!Array.isArray(locators) || !locators.length) throw Error("empty_alignment");
      let previous = 0;
      return locators.map((locator, index) => {
        const row = segment.get(source, label(locator));
        if (!row || typeof row.text !== "string" || !row.text.trim() || typeof row.ordinal !== "number" ||
            row.ordinal <= previous || (chapter !== undefined && row.chapter !== chapter))
          throw Error("alignment_mismatch");
        chapter = String(row.chapter);
        previous = row.ordinal;
        add.run(g.id, source, index, locator, previous);
        return row.text;
      });
    }
    const native = side(original, g.original), translated = side(translation, g.translation);
    if (g.review === "verified") groups.set(g.id, { native, translated });
  }
  const term = db.prepare("INSERT INTO glossary VALUES(?,?,?,?,?,?,?)");
  for (const t of plan.glossary) {
    const group = groups.get(t.group);
    if (!group || !group.native.some(text => text.includes(label(t.original))) ||
        !group.translated.some(text => text.includes(label(t.attested))) ||
        (t.entity !== undefined && !canon.prepare("SELECT 1 FROM entity WHERE id=?").get(label(t.entity))))
      throw Error("glossary_mismatch");
    term.run(label(t.id), t.entity ?? null, t.original, t.reading ?? null, label(t.preferred), t.attested, t.group);
  }
  return String(b.language);
}

function bindEvidence(db: DatabaseSync, canon: DatabaseSync, plan: BilingualPlan, draft: ActorDraft) {
  const { actor, original: source, route } = plan;
  if (!Array.isArray(draft.knownFacts)) throw Error("missing_fact_grants");
  const grants = draft.knownFacts.map(fact => ({ source, actor, fact: label(fact) }));
  const allowed = previewKnowledge(canon, { source, route, actor, through: draft.through, grants });
  if (grants.length !== allowed.facts.length) throw Error("invalid_fact_grants");
  const cutoff = canon.prepare("SELECT ordinal FROM segment WHERE source=? AND locator=?").get(source, draft.through)!;
  const group = db.prepare(`SELECT group_id FROM alignment_part p JOIN alignment a ON a.id=p.group_id
    WHERE source=? AND locator=? AND a.review='verified' AND NOT EXISTS
    (SELECT 1 FROM alignment_part q WHERE q.group_id=p.group_id AND q.source=p.source AND q.ordinal>?)`);
  const insert = db.prepare("INSERT INTO evidence VALUES(?,?,?,?,?,?)");
  for (const s of draft.sources) {
    let rows: Record<string, SQLOutputValue>[] = [];
    if (s.kind === "fact" && allowed.facts.some(f => f.id === s.ref)) {
      rows = canon.prepare("SELECT locator FROM fact_evidence WHERE source=? AND fact_id=?").all(source,s.ref);
    } else if (s.kind === "speech") {
      rows = canon.prepare(`SELECT locator FROM corpus_sample WHERE source=? AND id=? AND actor=?
        AND mode='speech' AND review='verified'`).all(source,s.ref,actor);
    }
    if (!rows.length) throw Error("unapproved_cif_evidence");
    for (const row of rows) {
      const match = group.get(source, row.locator, cutoff.ordinal);
      if (!match) throw Error("unaligned_or_future_evidence");
      insert.run(draft.scenario, s.id, s.kind, s.ref, row.locator, match.group_id);
    }
  }
}

function writeSnapshot(db: DatabaseSync, canon: DatabaseSync, file: string, base: WorldProfile,
  plan: BilingualPlan, draft: ActorDraft, language: string) {
  const actorId = plan.actor;
  const mentioned = new Set([...draft.entries, ...draft.references].flatMap(item => [
    ...item.sourceIds, ...("opposingSourceIds" in item ? item.opposingSourceIds : []),
  ]));
  if (draft.sources.some(s => !mentioned.has(s.id))) throw Error("unused_evidence");
  const actor: Actor = { actorId, sources: draft.sources.map(s => ({
    id: s.id, kind: s.kind === "fact" ? "prior-setting" : "authored-baseline",
  })), entries: draft.entries.map(({ translation, ...native }) => native) };
  const profile: Cif04Profile = { actorId, social: draft.social,
    references: draft.references.map(({ translation, ...native }) => native) };
  const world = { ...base, plugins: base.plugins.map(p => p.module.id !== "character-cif" ? p :
    { ...p, config: { ...object(p.config), actors: [actor], cif04: [profile] } }) };
  const pin = publishCifCatalog(file, world, draft.version, { id: draft.scenario, startAt: draft.startAt,
    profiles: [{ actorId, stageId: draft.stage, revision: draft.revision }] });
  withCifCatalog(base, file, pin);
  db.prepare("INSERT INTO snapshot VALUES(?,?,?,?,?,?,?)").run(draft.scenario, actorId, draft.stage,
    draft.revision, pin.version, pin.digest, draft.through);
  bindEvidence(db, canon, plan, draft);
  const add = db.prepare("INSERT INTO item_translation VALUES(?,?,?,?,?,?,?,?,?)");
  for (const collection of ["entry", "reference"] as const) {
    for (const item of collection === "entry" ? draft.entries : draft.references) {
      const digest = textDigest(item.text), tr = item.translation;
      if (tr !== undefined && (!tr || !Number.isSafeInteger(tr.revision) || tr.revision < 1 ||
          !/^[0-9a-f]{64}$/.test(tr.basedOn) || !["draft","verified"].includes(tr.review)))
        throw Error("invalid_translation");
      const status = !tr ? "missing" : tr.basedOn !== digest ? "stale" : tr.review;
      add.run(draft.scenario, collection, item.id, language, digest, tr?.basedOn ?? null,
        tr ? label(tr.text) : null, tr?.revision ?? null, status);
    }
  }
  return pin;
}

/** Publish native profiles and editorial notes together, without touching the input databases. */
export function publishBilingual(canonFile: string, output: string, base: WorldProfile, plan: BilingualPlan) {
  const target = resolve(output);
  if (existsSync(target)) throw Error("edition_exists");
  if (textDigest(readFileSync(canonFile)) !== plan.canonDigest || !plan.snapshots.length)
    throw Error("invalid_edition");
  const stage = mkdtempSync(join(dirname(target), ".edition-"));
  try {
    const canon = new DatabaseSync(canonFile, { readOnly: true });
    let pins;
    try {
      canon.exec("PRAGMA trusted_schema=OFF; BEGIN");
      const db = new DatabaseSync(join(stage, "review.sqlite"));
      try {
        db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
        db.exec(readFileSync(new URL("./bilingual.sql", import.meta.url), "utf8"));
        const language = writeAlignment(db, canon, plan, base.id);
        pins = plan.snapshots.map(s => writeSnapshot(db, canon, join(stage, "actors.cif.sqlite"), base, plan, s, language));
        if (db.prepare("PRAGMA foreign_key_check").get() || db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
          throw Error("invalid_review");
        db.exec("COMMIT");
      } finally { db.close(); }
    } finally { canon.close(); }
    renameSync(stage, target);
    return pins;
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

/** Resolve an editorial group against the exact source release. Never used for actor prompts. */
export function readAlignment(directory: string, canonFile: string, group: string) {
  const db = new DatabaseSync(join(directory, "review.sqlite"), { readOnly: true });
  try {
    const info = db.prepare("SELECT * FROM edition CROSS JOIN alignment WHERE alignment.id=?").get(group);
    if (!info || textDigest(readFileSync(canonFile)) !== info.canon_digest) throw Error("alignment_source_mismatch");
    const canon = new DatabaseSync(canonFile, { readOnly: true });
    try {
      const parts = db.prepare("SELECT locator FROM alignment_part WHERE group_id=? AND source=? ORDER BY position");
      const read = canon.prepare("SELECT locator,text,ruby FROM segment WHERE source=? AND locator=?");
      const side = (source: SQLOutputValue) => parts.all(group,source).map(part => {
        const row = read.get(source,part.locator);
        if (!row) throw Error("alignment_source_mismatch");
        return { locator: String(row.locator), text: String(row.text), ruby: JSON.parse(String(row.ruby)) };
      });
      return { original: side(info.original), translation: side(info.translation), review: info.review };
    } finally { canon.close(); }
  } finally { db.close(); }
}

/** Editor-only view. A stale draft is visible for correction but never chosen for display. */
export function readEdition(directory: string, scenario: string) {
  const db = new DatabaseSync(join(directory, "review.sqlite"), { readOnly: true });
  try {
    const snap = db.prepare("SELECT * FROM snapshot CROSS JOIN edition WHERE scenario=?").get(scenario);
    if (!snap) throw Error("unknown_scenario");
    const native = new DatabaseSync(join(directory, "actors.cif.sqlite"), { readOnly: true });
    try {
      const actor = native.prepare(`SELECT a.actor_key FROM cif_actor a JOIN cif_release_actor b USING(actor_key)
        JOIN cif_release r USING(release_id) WHERE r.world_id=? AND r.scenario_id=? AND r.digest=?
        AND r.version=? AND a.actor_id=? AND a.stage_id=? AND a.revision=?`)
        .get(snap.world, scenario, snap.pin, snap.version, snap.actor, snap.stage, snap.revision);
      if (!actor) throw Error("edition_mismatch");
      const tr = db.prepare("SELECT * FROM item_translation WHERE scenario=? AND collection=? AND item_id=? AND language=?");
      const refs = native.prepare("SELECT source_id,role FROM cif_item_source WHERE actor_key=? AND collection=? AND item_id=? ORDER BY role,position");
      const links = db.prepare("SELECT kind,ref,locator,group_id FROM evidence WHERE scenario=? AND source_id=? ORDER BY locator");
      return native.prepare("SELECT collection,item_id,kind,content FROM cif_item WHERE actor_key=? ORDER BY collection,position")
        .all(actor.actor_key).map(item => {
          const row = tr.get(scenario, item.collection, item.item_id, snap.reference_language);
          const text = String(item.content);
          if (!row || row.native_digest !== textDigest(text)) throw Error("edition_mismatch");
          const evidence = refs.all(actor.actor_key, item.collection, item.item_id).flatMap(ref =>
            links.all(scenario, ref.source_id).map(link => ({ ...ref, ...link })));
          const approved = row.review === "verified" && row.translated_digest === row.native_digest;
          return { id: String(item.item_id), collection: String(item.collection), kind: String(item.kind),
            text, display: approved ? String(row.translation) : text, translation: row.translation,
            status: row.review, evidence };
        });
    } finally { native.close(); }
  } finally { db.close(); }
}
