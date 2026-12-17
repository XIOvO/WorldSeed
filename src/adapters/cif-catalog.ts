import { readFileSync } from "node:fs";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { fingerprint } from "../kernel/kernel.ts";
import { object, type Json, type WorldProfile } from "../sdk/index.ts";
import { parseStoryTime } from "../sdk/services/story.ts";
import { COGNITION_RETRIEVAL_V1 } from "../sdk/services/cognition-retrieval.ts";
import { COGNITION_SOURCE, parseActors, type Actor } from "../plugins/character-cif/index.ts";
import { parseCif04, type Cif04Profile } from "../plugins/character-cif/profile04.ts";

const magic = 0x57434634; // WCF4
type Snapshot = { actors: Actor[]; cif04: Cif04Profile[] };
type Row = Record<string, SQLOutputValue>;
export type CifPin = { worldId: string; version: number; digest: string; scenarioId?: string };
type Stage = { actorId: string; stageId: string; revision: number };
export type CifScenario = { id: string; startAt: string; profiles: Stage[] };

function scenarioFor(data: Snapshot, input: CifScenario): CifScenario {
  const valid = (id: string) => typeof id === "string" && !!id.trim() && id.length <= 160;
  if (!valid(input.id) || !Array.isArray(input.profiles) || input.profiles.length !== data.actors.length)
    throw Error("cif_scenario_invalid");
  parseStoryTime(input.startAt);
  const profiles = data.actors.map(({ actorId }) => {
    const p = input.profiles.find(row => row.actorId === actorId);
    if (!p || !valid(p.stageId) || !Number.isSafeInteger(p.revision) || p.revision < 1)
      throw Error("cif_scenario_profile_invalid");
    return { actorId, stageId: p.stageId, revision: p.revision };
  });
  return { id: input.id, startAt: input.startAt, profiles };
}

function digest(worldId: string, version: number, data: Snapshot, scenario?: CifScenario) {
  return fingerprint({ worldId, version, ...data, ...(scenario ? { scenario } : {}) });
}
const invalid = (): never => { throw Error("cif_catalog_invalid"); };

function cifEntry(profile: WorldProfile) {
  const entries = profile.plugins.filter(p => p.module.id === "character-cif");
  if (entries.length !== 1) throw Error("cif_catalog_profile_required");
  const { inject, provides } = entries[0].module;
  if (!inject.includes(COGNITION_RETRIEVAL_V1) || !provides.includes(COGNITION_SOURCE))
    throw Error("cif04_requires_bounded_cif");
  return entries[0];
}
function checkKey(file: string, worldId: string, version: number) {
  if (!file.endsWith(".cif.sqlite") || !worldId.trim() || !Number.isSafeInteger(version) || version < 1) invalid();
}
function validate(actors: Json | undefined, cif04: Json | undefined): Snapshot {
  if (!cif04) return invalid();
  const roster = parseActors(actors);
  const profiles = Array.from(parseCif04(cif04, roster).values());
  return { actors: roster, cif04: profiles };
}
function checkDb(db: DatabaseSync, create: boolean) {
  const id = db.prepare("PRAGMA application_id").get()!.application_id;
  const version = db.prepare("PRAGMA user_version").get()!.user_version;
  if (create && id === 0 && version === 0 && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
    db.exec(readFileSync(new URL("./cif-catalog.sql", import.meta.url), "utf8"));
    db.exec(`PRAGMA application_id=${magic}; PRAGMA user_version=2;`);
  } else if (id !== magic || (version !== 2 && (create || version !== 1))) throw Error("cif_catalog_incompatible");
  if (db.prepare("PRAGMA foreign_key_check").get()) invalid();
  return version === 1;
}

function insert(db: DatabaseSync, pin: CifPin, data: Snapshot, scenario?: CifScenario) {
  const release = db.prepare("INSERT INTO cif_release(world_id,scenario_id,version,start_at,digest) VALUES(?,?,?,?,?)")
    .run(pin.worldId, pin.scenarioId ?? "", pin.version, scenario?.startAt ?? null, pin.digest).lastInsertRowid;
  const find = db.prepare("SELECT actor_key,digest FROM cif_actor WHERE world_id=? AND actor_id=? AND stage_id=? AND revision=?");
  const actor = db.prepare("INSERT INTO cif_actor(world_id,actor_id,stage_id,revision,digest) VALUES(?,?,?,?,?)");
  const bind = db.prepare("INSERT INTO cif_release_actor(release_id,world_id,actor_id,actor_key,position,profile_position) VALUES(?,?,?,?,?,?)");
  const source = db.prepare("INSERT INTO cif_source(actor_key,source_id,kind,position) VALUES(?,?,?,?)");
  const item = db.prepare(`INSERT INTO cif_item(actor_key,collection,item_id,position,kind,content,entry_version,
    section,status,confidence,target_id,social_position,facet,recognition,basis) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const relation = db.prepare("INSERT INTO cif_item_source(actor_key,collection,item_id,source_id,role,position) VALUES(?,?,?,?,?,?)");
  const cue = db.prepare("INSERT INTO cif_cue(actor_key,collection,item_id,position,cue) VALUES(?,?,?,?,?)");
  const profiles = new Map(data.cif04.map((profile, index) => [profile.actorId, { profile, index }]));
  data.actors.forEach((a, pos) => {
    const record = profiles.get(a.actorId), p = record?.profile;
    const stage = scenario?.profiles[pos];
    const identity = [pin.worldId, a.actorId, stage?.stageId ?? "", stage?.revision ?? pin.version];
    const hash = fingerprint({ actor: a, profile: p ?? null });
    const existing = find.get(...identity);
    if (existing && existing.digest !== hash) throw Error("cif_profile_revision_conflict");
    const key = existing?.actor_key ?? actor.run(...identity, hash).lastInsertRowid;
    bind.run(release, pin.worldId, a.actorId, key, pos, record?.index ?? null);
    if (existing) return;
    a.sources.forEach((s, i) => source.run(key, s.id, s.kind, i));
    function links(collection: string, id: string, support: string[], oppose: string[], cues: string[]) {
      support.forEach((s, i) => relation.run(key, collection, id, s, "support", i));
      oppose.forEach((s, i) => relation.run(key, collection, id, s, "oppose", i));
      cues.forEach((c, i) => cue.run(key, collection, id, i, c));
    }
    a.entries.forEach((e, i) => {
      const social = p?.social.findIndex(s => s.entryId === e.id) ?? -1;
      const link = p?.social[social];
      const fact = e.kind === "epistemic" ? e : undefined;
      item.run(key, "entry", e.id, i, e.kind, e.text, e.version, e.kind === "identity" ? e.section : null,
        fact?.status ?? null, fact?.confidence ?? null, e.kind === "social" ? e.targetId : null,
        link ? social : null, link?.facet ?? null, link?.recognition ?? null, null);
      links("entry", e.id, e.sourceIds, fact?.opposingSourceIds ?? [], link?.cues ?? []);
    });
    p?.references.forEach((r, i) => {
      item.run(key, "reference", r.id, i, r.kind, r.text, null, null, null, null, null, null, null, null, r.basis);
      links("reference", r.id, r.sourceIds, [], r.cues);
    });
  });
}

// Arrays are rebuilt in author order because the original save identity includes array order.
function read(db: DatabaseSync, pin: CifPin, legacy = false) {
  const release = legacy
    ? db.prepare("SELECT release_id,digest FROM cif_release WHERE world_id=? AND version=?").get(pin.worldId, pin.version)
    : db.prepare("SELECT * FROM cif_release WHERE world_id=? AND scenario_id=? AND version=?")
      .get(pin.worldId, pin.scenarioId ?? "", pin.version);
  if (!release || release.digest !== pin.digest || (legacy && pin.scenarioId !== undefined)) throw Error("cif_catalog_pin_mismatch");
  const rows = db.prepare(legacy ? "SELECT * FROM cif_actor WHERE release_id=? ORDER BY position" :
    `SELECT a.*, b.profile_position FROM cif_release_actor b JOIN cif_actor a USING(actor_key)
     WHERE b.release_id=? ORDER BY b.position`).all(release.release_id);
  const sources = db.prepare("SELECT source_id AS id,kind FROM cif_source WHERE actor_key=? ORDER BY position");
  const items = db.prepare("SELECT * FROM cif_item WHERE actor_key=? ORDER BY collection,position");
  const refs = db.prepare("SELECT * FROM cif_item_source WHERE actor_key=? ORDER BY collection,item_id,role,position");
  const cues = db.prepare("SELECT * FROM cif_cue WHERE actor_key=? ORDER BY collection,item_id,position");
  const actors: Json[] = [], profiles: { pos: number; value: Json }[] = [];
  for (const a of rows) {
    const key = a.actor_key;
    const entries: Json[] = [], references: Json[] = [], social: { pos: number; value: Json }[] = [];
    const lists = new Map<string, SQLOutputValue[]>();
    function list(row: Row, role: string) {
      const id = JSON.stringify([row.collection, row.item_id, role]);
      if (!lists.has(id)) lists.set(id, []);
      return lists.get(id)!;
    }
    for (const row of refs.all(key)) list(row, String(row.role)).push(row.source_id);
    for (const row of cues.all(key)) list(row, "cue").push(row.cue);
    for (const row of items.all(key)) {
      const common = { id: row.item_id, kind: row.kind, text: row.content, sourceIds: list(row, "support") };
      const opposingSourceIds = list(row, "oppose"), tags = list(row, "cue");
      if (row.kind !== "epistemic" && opposingSourceIds.length) invalid();
      if (row.collection === "reference") {
        references.push({ ...common, use: "actor", basis: row.basis, cues: tags } as Json);
        continue;
      }
      const extra: Record<string, SQLOutputValue | SQLOutputValue[]> = row.kind === "identity" ? { section: row.section } :
        row.kind === "epistemic" ? { status: row.status, confidence: row.confidence, opposingSourceIds } :
        row.kind === "social" ? { targetId: row.target_id } : {};
      entries.push({ ...common, version: row.entry_version, ...extra } as Json);
      if (row.social_position !== null) {
        social.push({ pos: Number(row.social_position), value: { entryId: row.item_id, facet: row.facet,
          recognition: row.recognition, cues: tags } as Json });
      } else if (tags.length) invalid();
    }
    actors.push({ actorId: a.actor_id, sources: sources.all(key), entries } as Json);
    if (a.profile_position !== null) {
      profiles.push({ pos: Number(a.profile_position), value: { actorId: a.actor_id,
        references, social: social.sort((x, y) => x.pos - y.pos).map(x => x.value) } as Json });
    } else if (references.length || social.length) invalid();
  }
  const data = validate(actors, profiles.sort((x, y) => x.pos - y.pos).map(x => x.value));
  const scenario = pin.scenarioId === undefined ? undefined : scenarioFor(data, {
    id: pin.scenarioId, startAt: String(release.start_at),
    profiles: rows.map(r => ({ actorId: String(r.actor_id), stageId: String(r.stage_id), revision: Number(r.revision) })),
  });
  if (digest(pin.worldId, pin.version, data, scenario) !== pin.digest) throw Error("cif_catalog_digest_mismatch");
  if (!legacy) data.actors.forEach((actor, i) => {
    const profile = data.cif04.find(p => p.actorId === actor.actorId) ?? null;
    if (rows[i].digest !== fingerprint({ actor, profile })) throw Error("cif_catalog_digest_mismatch");
  });
  return { data, scenario };
}

/** Offline authoring only. No model, evidence, save connection or arbitrary plugin settings. */
export function publishCifCatalog(file: string, world: WorldProfile, version: number, input?: CifScenario): CifPin {
  const worldId = world.id;
  checkKey(file, worldId, version);
  const config = object(cifEntry(world).config);
  const data = validate(config.actors, config.cif04);
  const scenario = input && scenarioFor(data, input);
  const pin: CifPin = { worldId, version, digest: digest(worldId, version, data, scenario),
    ...(scenario ? { scenarioId: scenario.id } : {}) };
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE");
    checkDb(db, true);
    const existing = db.prepare("SELECT digest FROM cif_release WHERE world_id=? AND scenario_id=? AND version=?")
      .get(worldId, pin.scenarioId ?? "", version);
    if (existing && existing.digest !== pin.digest) throw Error("cif_catalog_version_conflict");
    if (!existing) insert(db, pin, data, scenario);
    read(db, pin);
    db.exec("COMMIT");
    return pin;
  } finally {
    try { if (db.isTransaction) db.exec("ROLLBACK"); } finally { db.close(); }
  }
}

/** Load a pinned baseline before boot. Existing domain policies and plugin order stay in the world. */
export function withCifCatalog<T extends WorldProfile>(base: T, file: string, pin: CifPin): Omit<T, keyof WorldProfile> & WorldProfile {
  checkKey(file, pin.worldId, pin.version);
  if (base.id !== pin.worldId) throw Error("cif_catalog_world_mismatch");
  const entry = cifEntry(base), config = object(entry.config);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    const { data, scenario } = read(db, pin, checkDb(db, false));
    const names = parseActors(config.actors).map(a => a.actorId);
    if (names.length !== data.actors.length || data.actors.some((a, i) => a.actorId !== names[i])) throw Error("cif_catalog_roster_mismatch");
    const plugins = base.plugins.map(p => p === entry ? { ...p, config: { ...config, ...data } } : p);
    if (!scenario) return { ...base, plugins };
    const clocks = plugins.filter(p => p.module.id === "day-clock");
    if (clocks.length !== 1) throw Error("cif_scenario_clock_required");
    const clock = clocks[0], settings = object(clock.config);
    if (!Object.hasOwn(settings, "date") || !Object.hasOwn(settings, "secondOfDay")) throw Error("cif_scenario_clock_required");
    const date = scenario.startAt.slice(0, 10);
    const secondOfDay = (parseStoryTime(scenario.startAt) - parseStoryTime(date + "T00:00:00")) / 1000;
    return { ...base, id: base.id + "-scenario-" + pin.digest,
      plugins: plugins.map(p => p === clock ? { ...p, config: { ...settings, date, secondOfDay } } : p) };
  } finally { db.close(); }
}
