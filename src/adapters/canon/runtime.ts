import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { object, type Json, type WorldProfile } from "../../sdk/index.ts";
import { COMMISSION_ACTIONS_V1, COMMISSION_FACTS_V1, COMMISSION_OPPORTUNITY_V1 } from "../../sdk/services/commission.ts";
import type { ContextSourceBinding } from "../../sdk/services/context.ts";
import { PERCEPTION_V1 } from "../../sdk/services/perception.ts";
import { parseStoryTime } from "../../sdk/services/story.ts";
import { contextBuilder } from "../../plugins/context-builder/index.ts";
import { COGNITION_SOURCE } from "../../plugins/character-cif/index.ts";
import { BOUND_COGNITION, scopedCognition, CANON_CONTEXT, canonContext } from "../../plugins/canon-context/index.ts";
import { commission } from "../../plugins/commission/index.ts";
import { storyCommissionOpportunity } from "../../plugins/commission/opportunity.ts";
import { recordedMetadata, RECORDED_METADATA_V1 } from "../../plugins/evidence/recorded-metadata.ts";
import { activityClockWorld } from "../../worlds/activity-clock-campus.ts";
import { declaredActionWorld } from "../../worlds/declared-action-campus.ts";
import { eventEvidenceWorld } from "../../worlds/event-evidence-campus.ts";
import { withGm } from "../../worlds/gm-campus.ts";
import { withWorldOpening } from "../../worlds/opening-world.ts";
import { withWorldSchedule } from "../../worlds/scheduled-campus.ts";
import { withStoryFlags, withStoryRules } from "../../worlds/story-world.ts";
import { withCifCatalog, type CifPin } from "../cif-catalog.ts";
import { previewKnowledge } from "./preview.ts";

export interface CanonOpening {
  pin: CifPin;
  digest: string;
  source: string;
  route: string;
  through: string;
  actor: string;
}

/** Authoring step. Freeze this selection in a trusted world template before boot. */
export function selectCanonOpening(directory: string, scenario: string): CanonOpening {
  const db = new DatabaseSync(join(directory, "review.sqlite"), { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    const row = db.prepare("SELECT * FROM snapshot CROSS JOIN edition WHERE scenario=?").get(scenario);
    if (!row) throw Error("canon_scenario_missing");
    return { pin: { worldId: String(row.world), scenarioId: scenario, version: Number(row.version), digest: String(row.pin) },
      digest: String(row.canon_digest), source: String(row.original), route: String(row.route),
      through: String(row.through_locator), actor: String(row.actor) };
  } finally { db.close(); }
}

export interface CanonScene {
  opening: Json;
  settings: string[];
  // A template provides the proposed task and window. A book does not decide the outcome.
  offer?: { event: string; node: string; requester: string; task: string; title: string;
    work: string; profile: string; motive: string; opens: string; closes: string };
}

export function readCanon<T>(file: string, selection: CanonOpening, read: (db:DatabaseSync)=>T) {
  const { source, pin } = selection;
  if (!pin.scenarioId || createHash("sha256").update(readFileSync(file)).digest("hex") !== selection.digest)
    throw Error("canon_release_mismatch");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema=OFF; BEGIN");
    const book = db.prepare("SELECT work,role FROM source_document WHERE id=?").get(source);
    if (book?.work !== pin.worldId || book.role !== "original") throw Error("canon_book_mismatch");
    return read(db);
  } finally { db.close(); }
}

export function readSettings(db: DatabaseSync, selection: CanonOpening, ids: string[]) {
  const {source,route,actor,through} = selection;
  const grants = ids.map(fact => ({ source, actor, fact }));
  const { facts } = previewKnowledge(db, { source, route, actor, through, grants });
  if (facts.length !== grants.length || facts.some(f => f.kind !== "setting")) throw Error("canon_setting_unavailable");
  return facts.map(f => ({ id: String(f.id), text: String(f.summary) }));
}

export function readEvent(db: DatabaseSync, selection: CanonOpening,
  offer: { event:string; opens:string; closes:string }, participants: string[]) {
  const {source,through} = selection;
  const row = db.prepare(`SELECT e.title,e.location,e.relation,e.anchor,e.days,min(s.ordinal) AS first
    FROM canon_event e JOIN event_evidence x ON (x.source,x.event_id)=(e.source,e.id)
    JOIN segment s ON (s.source,s.locator)=(x.source,x.locator)
    WHERE e.source=? AND e.id=? AND x.role='body' GROUP BY e.source,e.id`).get(source,offer.event);
  const cutoff = db.prepare("SELECT ordinal FROM segment WHERE source=? AND locator=?").get(source,through);
  const present = db.prepare("SELECT 1 FROM event_participant WHERE source=? AND event_id=? AND actor=?");
  if (!row || !cutoff || !row.location || Number(row.first) <= Number(cutoff.ordinal) ||
      !participants.length || new Set(participants).size !== participants.length || !participants.every(id => present.get(source,offer.event,id)) ||
      parseStoryTime(offer.opens) >= parseStoryTime(offer.closes)) throw Error("canon_event_unavailable");
  return { id: offer.event, title: String(row.title), location: String(row.location),
    relation: row.relation, anchor: row.anchor, days: row.days };
}

export function mountCanon(loaded: WorldProfile, opening: Json, events: string[],
  audience: Json, provider: WorldProfile["plugins"][number], cast = false) {
  const history = eventEvidenceWorld(loaded, events.length ? [{
    module: { module: recordedMetadata, config: null },
    bindings: events.map(eventType=>({eventType,service:RECORDED_METADATA_V1})),
  }] : []);
  const timed = withWorldSchedule(activityClockWorld(history), { trips: [], notices: [] });
  const opened = withWorldOpening(timed, opening);
  const plugins = opened.plugins.map(p => {
    if (p.module.id !== "context-builder") return p;
    const config = object(p.config);
    const bindings = config.sources as unknown as ContextSourceBinding[];
    if (!bindings.some(s => s.service === COGNITION_SOURCE && s.scope === "actor")) throw Error("canon_cognition_missing");
    const sources = bindings.map(s => s.service === COGNITION_SOURCE ? { ...s, service: BOUND_COGNITION } : s);
    sources.push({ service: CANON_CONTEXT, scope: "actor" });
    return { module: contextBuilder(sources, p.module.inject.includes(PERCEPTION_V1)),
      config: { ...config, sources: sources.map(s => ({ ...s })) } };
  });
  const builder = plugins.findIndex(p => p.module.id === "context-builder");
  if (builder < 0) throw Error("canon_context_missing");
  plugins.splice(builder, 0, { module: scopedCognition(COGNITION_SOURCE,cast), config: audience },provider);
  return { ...opened, plugins };
}

/** Single-actor, single-commission slice. Bind the scenario clock BEFORE the event time projector. */
export function composeCanonScene(base: WorldProfile, files: { canon: string; cif: string },
  selected: CanonOpening, scene: CanonScene) {
  const { settings, event } = readCanon(files.canon, selected, db=>({
    settings: readSettings(db,selected,scene.settings),
    event: scene.offer ? readEvent(db,selected,scene.offer,[selected.actor,scene.offer.requester]) : null,
  }));
  const loaded = withCifCatalog(base, files.cif, selected.pin);
  const cif = loaded.plugins.find(p => p.module.id === "character-cif")!;
  const roster = object(cif.config).actors;
  if (!Array.isArray(roster) || roster.length !== 1 || object(roster[0]).actorId !== selected.actor)
    throw Error("canon_actor_mismatch");
  const offer = scene.offer;
  const mounted = mountCanon(loaded,scene.opening,offer ? ["commission.received"] : [],{actor:selected.actor},
    { module: canonContext, config: { revision: selected.digest, actor: selected.actor,
    source: selected.source, route: selected.route, through: selected.through, facts: settings, request: offer?.task ?? null } });
  const {plugins} = mounted;
  if (!offer || !event) return { profile: declaredActionWorld(mounted), candidate: null };
  const { node, opens, closes, task, title, requester, work, profile, motive } = offer;
  const board = event.location;
  const locations = object(object(plugins.find(p => p.module.id === "navigation")!.config).locations);
  if (![board,work].every(id => Object.hasOwn(locations,id))) throw Error("canon_location_missing");
  const playable = declaredActionWorld({ ...mounted, plugins: [...plugins, { module: commission,
    config: { id: task, title, requester, member: selected.actor, board, work, profile, motive } }] }, [COMMISSION_ACTIONS_V1]);
  const flag = "canon-arrived";
  const gated = withStoryFlags(playable, [{ id: flag, kind: "boolean", initial: false }],
    [{ event: "move.arrived", where: { to: board }, flag, value: true }]);
  const rule = { id: node, opens, closes, when: { flag, equals: true },
    completion: { service: COMMISSION_FACTS_V1, id: task } } as const;
  const story = withStoryRules(gated, [rule], { flags: true }, [COMMISSION_FACTS_V1]);
  const world = withGm({ ...story, plugins: [...story.plugins, {
    module: storyCommissionOpportunity, config: { node, closes, sourceEvent: event.id },
  }] }, [COMMISSION_OPPORTUNITY_V1]);
  return { profile: world, candidate: { ...event, rule } };
}
