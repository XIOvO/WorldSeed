import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

type Review = "raw" | "auto" | "verified";
type Reference = number | string; // verified legacy line or exact XHTML block locator
type Citation<Role> = { ref: Reference; role: Role };
export interface KnowledgePlan {
  source: string;
  sha256: string;
  route: string;
  legacy?: { line: number; locator: string; digest: string }[];
  outsideLines?: number[];
  facts: {
    id: string; subject: string; predicate: string; object?: string | null;
    kind: "setting" | "claim" | "observation" | "perspective";
    scope: "public" | "scene" | "private"; attributedTo?: string | null;
    summary: string; review: Review;
    evidence: Citation<"support" | "report" | "contradiction">[];
  }[];
  events: {
    id: string; title: string; location?: string | null; participants: string[];
    relation: "origin" | "same_scene_day" | "next_day" | "later"; anchor?: string | null;
    evidence: Citation<"body" | "time" | "recap">[];
  }[];
  samples: {
    id: string; event: string; ref: Reference; actor: string; target?: string | null;
    mode: "speech" | "mind" | "action"; style: string; intent?: string | null; review: Review;
  }[];
}

function name(value: string) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw Error("invalid_annotation");
  return value;
}
function lineNumber(n: number) {
  if (!Number.isSafeInteger(n) || n < 1) throw Error("invalid_line");
  return n;
}

// Reconstruct the old export only for matching. Never alter the clean text.
function legacyDigest(text: string, ruby: string) {
  const chars = Array.from(text);
  for (const mark of JSON.parse(ruby).reverse()) chars.splice(mark.end, 0, mark.reading);
  return createHash("sha256").update(chars.join("").trim()).digest("hex");
}

export function writeKnowledge(db: DatabaseSync, plans: KnowledgePlan[]) {
  if (!Array.isArray(plans) || !plans.length) throw Error("empty_knowledge");
  db.exec(readFileSync(new URL("./knowledge.sql", import.meta.url), "utf8"));
  return plans.map(plan => writeSource(db, plan));
}

function writeSource(db: DatabaseSync, plan: KnowledgePlan) {
  const source = name(plan.source);
  const book = db.prepare("SELECT role,sha256 FROM source_document WHERE id=?").get(source);
  if (book?.role !== "original" || plan.sha256 !== book.sha256) throw Error("wrong_evidence_source");
  db.prepare("INSERT INTO knowledge_source VALUES(?,?)").run(source, name(plan.route));
  const segment = db.prepare("SELECT text,ruby FROM segment WHERE source=? AND locator=?");
  const mapping = db.prepare("INSERT INTO legacy_line VALUES(?,?,?)");
  const lines = new Map<number, string>();
  for (const item of plan.legacy ?? []) {
    const row = segment.get(source, name(item.locator));
    if (!row || !String(row.text).trim() || legacyDigest(String(row.text), String(row.ruby)) !== item.digest)
      throw Error("legacy_mismatch");
    mapping.run(source, lineNumber(item.line), item.locator);
    lines.set(item.line, item.locator);
  }
  const outside = new Set((plan.outsideLines ?? []).map(lineNumber));
  for (const n of outside) if (lines.has(n)) throw Error("conflicting_line");
  function locate(ref: Reference) {
    const path = typeof ref === "number" ? lines.get(lineNumber(ref)) : name(ref);
    if (!path || !String(segment.get(source, path)?.text ?? "").trim()) throw Error("invalid_evidence");
    return path;
  }

  const event = db.prepare("INSERT INTO canon_event VALUES(?,?,?,?,?,?,?)");
  const participant = db.prepare("INSERT INTO event_participant VALUES(?,?,?)");
  const eventLink = db.prepare("INSERT INTO event_evidence VALUES(?,?,?,?)");
  const person = db.prepare("SELECT 1 FROM entity WHERE id=? AND kind='person'");
  for (const e of plan.events) {
    if (e.id === e.anchor || !e.evidence.some(link => link.role === "body")) throw Error("invalid_event");
    const days = e.relation === "next_day" ? 1 : e.relation === "same_scene_day" ? 0 : null;
    event.run(source, name(e.id), name(e.title), e.location ?? null, e.relation, e.anchor ?? null, days);
    for (const actor of e.participants) {
      if (!person.get(actor)) throw Error("invalid_participant");
      participant.run(source, e.id, actor);
    }
    for (const link of e.evidence) eventLink.run(source, e.id, locate(link.ref), link.role);
  }

  const fact = db.prepare("INSERT INTO fact VALUES(?,?,?,?,?,?,?,?,?,?)");
  const factLink = db.prepare("INSERT INTO fact_evidence VALUES(?,?,?,?)");
  const pending = db.prepare("INSERT INTO pending_fact VALUES(?,?,?)");
  const ids = new Set<string>();
  const deferred: string[] = [];
  for (const f of plan.facts) {
    if (ids.has(name(f.id)) || !f.evidence.some(link => link.role === "support" || link.role === "report"))
      throw Error("invalid_fact");
    ids.add(f.id);
    const links = f.evidence.map(({ ref, role }) => ({
      role, ref: typeof ref === "number" && outside.has(ref) ? ref : locate(ref),
    }));
    const missing = links.filter(link => typeof link.ref === "number");
    if (missing.length) {
      deferred.push(f.id);
      for (const link of missing) pending.run(source, f.id, link.ref);
      continue;
    }
    if (f.kind === "setting" && !links.some(link => link.role === "support")) throw Error("unsupported_setting");
    if (f.kind === "perspective" && f.scope !== "private") throw Error("invalid_perspective");
    if (f.attributedTo != null && !person.get(f.attributedTo)) throw Error("invalid_owner");
    fact.run(source, f.id, name(f.subject), name(f.predicate), f.object ?? null, f.kind,
      f.scope, f.attributedTo ?? null, name(f.summary), f.review);
    for (const link of links) factLink.run(source, f.id, link.ref, link.role);
  }

  const sample = db.prepare("INSERT INTO corpus_sample VALUES(?,?,?,?,?,?,?,?,?,?)");
  for (const s of plan.samples) {
    sample.run(source, name(s.id), s.event, locate(s.ref), s.actor, s.target ?? null,
      s.mode, name(s.style), s.intent ?? null, s.review);
  }
  return { source, mapped: lines.size, facts: ids.size - deferred.length, deferred,
    events: plan.events.length, samples: plan.samples.length };
}
