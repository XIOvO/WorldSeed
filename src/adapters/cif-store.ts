import { CIF_ACTIVATION_V1 } from "../sdk/services/character-activation.ts";
import { readFileSync } from "node:fs";
import { canonical, type StateCodec, type StateLayout } from "../kernel/kernel.ts";
import { object, type Json, type JsonObject, type WorldProfile } from "../sdk/index.ts";
import type { EventEvidenceRecord } from "../sdk/services/evidence-events.ts";
import type { DailyMemory } from "../sdk/services/daily-memory.ts";
import type { Actor } from "../plugins/character-cif/index.ts";

const invalid = (): never => { throw Error("cif_storage_invalid"); };
const parse = (value: unknown): JsonObject => object(JSON.parse(String(value)));
const encode = (value: unknown) => canonical(value as Json);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function added<T>(before: T[] = [], after: T[]): T[] {
  if (before.length > after.length || before.some((v, i) => !same(v, after[i]))) invalid();
  return after.slice(before.length);
}

// Headers contain cursors and bounded metadata. Repeated content lives in ordered SQL rows.
type Evidence = { schemaVersion: number; cursor: number; records: EventEvidenceRecord[] };
const evidence: StateCodec = {
  write(db, previous, next) {
    const { records, ...head } = next as unknown as Evidence;
    if (head.schemaVersion !== 2) invalid();
    const insert = db.prepare("INSERT INTO cif_evidence VALUES(?,?,?,?,?,?)");
    const audience = db.prepare("INSERT INTO cif_observation VALUES(?,?,?)");
    for (const { id, sourceSequence, sourceType, location, audience: actors, ...rest } of
      added((previous as unknown as Evidence)?.records, records)) {
      insert.run(id, sourceSequence, sourceType, rest.time?.second ?? null, location, encode(rest));
      actors.forEach((actor, pos) => audience.run(actor, id, pos));
    }
    return head;
  },
  read(db, header) {
    const rows = db.prepare(`SELECT e.*, (SELECT json_group_array(actor_id ORDER BY pos)
      FROM cif_observation o WHERE o.evidence_id=e.evidence_id) AS audience
      FROM cif_evidence e ORDER BY event_sequence`).all();
    return { ...object(header), records: rows.map(r => ({
      ...parse(r.detail), id: r.evidence_id, sourceSequence: r.event_sequence,
      sourceType: r.event_type, location: r.location, audience: JSON.parse(String(r.audience)),
    })) } as Json;
  },
};

type Diary = { actors: { id: string; next: number; after: number; days: DailyMemory[] }[] };
const diary: StateCodec = {
  write(db, previous, next) {
    const old = (previous as unknown as Diary)?.actors;
    const day = db.prepare("INSERT INTO cif_day VALUES(?,?,?)");
    const item = db.prepare("INSERT INTO cif_memory VALUES(?,?,?,?,?,?,?)");
    const source = db.prepare("INSERT INTO cif_memory_source VALUES(?,?,?,?)");
    const { actors, ...header } = next as unknown as Diary;
    return { ...header, actors: actors.map(({ days, ...a }) => {
      for (const d of added(old?.find(x => x.id === a.id)?.days, days)) {
        if (d.actorId !== a.id) invalid();
        day.run(a.id, d.day, d.summary);
        d.entries.forEach(({ id, content, importance, evidenceIds, ...rest }, pos) => {
          item.run(a.id, id, d.day, content, importance, pos, encode(rest));
          evidenceIds.forEach((ref, i) => source.run(a.id, id, ref, i));
        });
      }
      return a;
    }) };
  },
  read(db, header) {
    const h = object(header);
    const days = db.prepare("SELECT day,summary FROM cif_day WHERE actor_id=? ORDER BY day");
    const entries = db.prepare(`SELECT m.*, (SELECT json_group_array(evidence_id ORDER BY pos)
      FROM cif_memory_source s WHERE s.actor_id=m.actor_id AND s.memory_id=m.memory_id) AS refs
      FROM cif_memory m WHERE actor_id=? ORDER BY day,pos`);
    return { ...h, actors: (h.actors as JsonObject[]).map(a => {
      const id = String(a.id);
      const byDay = new Map(days.all(id).map(d => [d.day, { actorId: id, ...d, entries: [] as Json[] }]));
      for (const e of entries.all(id)) {
        const d = byDay.get(e.day) ?? invalid();
        d.entries.push({ ...parse(e.detail), id: e.memory_id, content: e.content,
          importance: e.importance, evidenceIds: JSON.parse(String(e.refs)) } as Json);
      }
      return { ...a, days: [...byDay.values()] };
    }) } as Json;
  },
};

type Tracking = { targetId: string; revisions: JsonObject[]; impacts: JsonObject[] };
type Mind = { schemaVersion: number; actors: (Actor & { tracking: Tracking[] })[] };
const cognition: StateCodec = {
  write(db, previous, next) {
    const { actors, ...header } = next as unknown as Mind;
    if (header.schemaVersion !== 6) invalid();
    const old = (previous as unknown as Mind)?.actors;
    const entry = db.prepare("INSERT INTO cif_cognition VALUES(?,?,?,?,?,?)");
    const version = db.prepare("INSERT INTO cif_revision VALUES(?,?,?,?,?,?,?,?,?)");
    const retire = db.prepare(`UPDATE cif_revision SET retired_day=?, audit_detail=?
      WHERE actor_id=? AND item_id=? AND version=? AND content=? AND retired_day IS NULL`);
    const impact = db.prepare("INSERT INTO cif_impact VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    return { ...header, actors: actors.map(({ entries, tracking, ...a }) => {
      const id = a.actorId, before = old?.find(v => v.actorId === id);
      entries.forEach((e, pos) => {
        const prior = before?.entries.find(x => x.id === e.id);
        if (prior && same(prior, e)) return;
        if (!prior) entry.run(id, e.id, e.kind, e.kind === "identity" ? e.section : null,
          e.kind === "social" ? e.targetId : null, pos);
        const t = tracking.find(x => x.targetId === e.id);
        for (const r of added(before?.tracking.find(x => x.targetId === e.id)?.revisions, t?.revisions ?? [])) {
          const { day, version: v, text, ...audit } = r;
          if (prior) {
            if (retire.run(Number(day), encode(audit), id, e.id, Number(v), String(text)).changes !== 1) invalid();
          } else version.run(id, e.id, Number(v), String(text), null, null, Number(day), null, encode(audit));
        }
        const fact = e.kind === "epistemic" ? e : undefined;
        version.run(id, e.id, e.version, e.text, fact?.status ?? null, fact?.confidence ?? null, null,
          encode({ sourceIds: e.sourceIds, ...(fact ? { opposingSourceIds: fact.opposingSourceIds } : {}) }), null);
      });
      return { ...a, tracking: tracking.map(({ impacts, revisions, ...t }) => {
        const prior = before?.tracking.find(x => x.targetId === t.targetId)?.impacts;
        added(prior, impacts).forEach((value, i) => {
          const { version, evidenceId, groupId, direction, effective, reason, day, targetId, ...rest } = value;
          if (targetId !== t.targetId) invalid();
          impact.run(id, t.targetId, Number(version), String(evidenceId), String(groupId), String(direction),
            Number(effective), String(reason), Number(day), (prior?.length ?? 0) + i, encode(rest));
        });
        return t;
      }) };
    }) } as Json;
  },
  read(db, header) {
    const h = object(header);
    const current = db.prepare(`SELECT c.*, r.version, r.content, r.status, r.confidence, r.detail
      FROM cif_cognition c JOIN cif_revision r USING(actor_id,item_id)
      WHERE c.actor_id=? AND r.retired_day IS NULL ORDER BY c.pos`);
    const retired = db.prepare(`SELECT * FROM cif_revision WHERE actor_id=? AND item_id=?
      AND retired_day IS NOT NULL ORDER BY version`);
    const impacts = db.prepare("SELECT * FROM cif_impact WHERE actor_id=? AND item_id=? ORDER BY pos");
    return { ...h, actors: (h.actors as JsonObject[]).map(a => {
      const id = String(a.actorId);
      const entries = current.all(id).map(r => ({
        ...parse(r.detail), id: r.item_id, kind: r.kind, version: r.version, text: r.content,
        ...(r.section !== null ? { section: r.section } : {}),
        ...(r.target_id !== null ? { targetId: r.target_id } : {}),
        ...(r.status !== null ? { status: r.status, confidence: r.confidence } : {}),
      }));
      const tracking = (a.tracking as JsonObject[]).map(t => {
        const target = String(t.targetId);
        return { ...t, revisions: retired.all(id, target).map(r => ({
          ...parse(r.audit_detail), day: r.retired_day, version: r.version, text: r.content,
        })), impacts: impacts.all(id, target).map(r => ({
          ...parse(r.detail), targetId: target, version: r.version, evidenceId: r.evidence_id,
          groupId: r.group_id, direction: r.direction, effective: r.effective, reason: r.reason, day: r.day,
        })) };
      });
      return { ...a, entries, tracking };
    }) } as Json;
  },
};

type Condition = { actors: { actor: string; items: { field: string; text: string; phase?: string; since: number; until?: number }[] }[] };
const condition: StateCodec = {
  write(db, previous, next) {
    const { actors, ...h } = next as unknown as Condition;
    const old = (previous as unknown as Condition)?.actors ?? [];
    const remove = db.prepare("DELETE FROM cif_condition WHERE actor_id=?");
    const put = db.prepare("INSERT INTO cif_condition VALUES(?,?,?,?,?,?,?)");
    for (const a of old) if (!actors.some(b => b.actor === a.actor)) remove.run(a.actor);
    return { ...h, actors: actors.map(({ items, ...a }) => {
      if (!same(old.find(b => b.actor === a.actor)?.items, items)) {
        remove.run(a.actor);
        items.forEach((i, pos) => put.run(a.actor, i.field, i.text, i.phase ?? null, i.since, i.until ?? null, pos));
      }
      return a;
    }) };
  },
  read(db, header) {
    const h = object(header);
    const items = db.prepare("SELECT * FROM cif_condition WHERE actor_id=? ORDER BY pos");
    return { ...h, actors: (h.actors as JsonObject[]).map(a => ({
      ...a, items: items.all(String(a.actor)).map(r => ({ field: r.field, text: r.content, since: r.since_second,
        ...(r.phase !== null ? { phase: r.phase } : {}), ...(r.until_second !== null ? { until: r.until_second } : {}) })),
    })) } as Json;
  },
};

const schema = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
let sql: string | undefined;
export const cifStore: StateLayout = {
  id: "cif.rows.v1", version: 1,
  get schema() { return sql ??= schema("./cif-runtime.sql") + "\n" + schema("./cif-store.sql"); },
  codecs: new Map([["evidence", evidence], ["daily-memory", diary], ["cognition", cognition], ["character-state", condition]]),
};

export function playerLayout(world: WorldProfile): StateLayout | undefined {
  const cif = world.plugins.find(p => p.module.id === "character-cif");
  return cif?.module.provides.includes(CIF_ACTIVATION_V1) && Array.isArray(object(cif.config).cif04) ? cifStore : undefined;
}
