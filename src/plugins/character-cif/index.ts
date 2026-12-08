import { DOMAIN_REGISTRY, domainRegistry, type Json, type JsonObject, type PluginModule } from "../../sdk/index.ts";
import type { ContextFragment, ContextSourceV1 } from "../../sdk/services/context.ts";

export const COGNITION_SOURCE = "world.context-source.cognition.v1";

// These types are private to the CIF implementation, not a public cognition taxonomy.
const sections = ["self-model", "core-schema", "needs", "values", "possible-self", "dream", "commitment", "appraisal", "expression"] as const;
const statuses = ["accepted", "likely", "possible", "uncertain", "contested", "rejected", "unknown", "outdated"] as const;
type Base = { id: string; version: number; text: string; sourceIds: string[] };
export type Entry = Base & ({ kind: "identity"; section: string } | { kind: "epistemic"; status: string; confidence: number; opposingSourceIds: string[] } | { kind: "belief" } | { kind: "social"; targetId: string });
export type Actor = { actorId: string; sources: { id: string; kind: "authored-baseline" | "prior-setting" }[]; entries: Entry[] };

function invalid(): never { throw Error("cif_baseline_invalid"); }
function record(value: Json | undefined, keys: readonly string[]): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) return invalid();
  return value;
}
function text(value: Json | undefined, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) return invalid();
  return value;
}
function id(value: Json | undefined): string {
  const result = text(value, 160);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(result)) return invalid();
  return result;
}
function list(value: Json | undefined, max: number, min = 0): Json[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) return invalid();
  return value;
}
function distinct(values: readonly string[]) { if (new Set(values).size !== values.length) invalid(); }
function sourceRefs(value: Json | undefined, known: ReadonlySet<string>, min: number): string[] {
  const refs = list(value, 32, min).map(id);
  distinct(refs);
  if (refs.some(ref => !known.has(ref))) invalid();
  return refs;
}
function parseEntry(value: Json, known: ReadonlySet<string>): Entry {
  const input = record(value, ["id", "version", "text", "sourceIds", "kind", "section", "status", "confidence", "opposingSourceIds", "targetId"]);
  const kind = input.kind;
  const baseKeys = ["id", "version", "text", "sourceIds", "kind"];
  const extra = kind === "identity" ? ["section"] : kind === "epistemic" ? ["status", "confidence", "opposingSourceIds"] : kind === "social" ? ["targetId"] : kind === "belief" ? [] : invalid();
  if (Object.keys(input).some(k => ![...baseKeys, ...extra].includes(k))) invalid();
  if (typeof input.version !== "number" || !Number.isSafeInteger(input.version) || input.version < 1) invalid();
  const base: Base = { id: id(input.id), version: input.version, text: text(input.text, 4000), sourceIds: sourceRefs(input.sourceIds, known, 1) };
  if (kind === "identity") {
    const section = text(input.section, 64);
    if (!sections.some(s => s === section)) invalid();
    return { ...base, kind, section };
  }
  if (kind === "epistemic") {
    const status = text(input.status, 32), confidence = input.confidence;
    if (!statuses.some(s => s === status) || typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) invalid();
    const opposingSourceIds = sourceRefs(input.opposingSourceIds, known, 0);
    return { ...base, kind, status, confidence, opposingSourceIds };
  }
  if (kind === "social") return { ...base, kind, targetId: text(input.targetId, 160) };
  if (kind === "belief") return { ...base, kind };
  return invalid();
}
export function parseActors(value: Json | undefined): Actor[] {
  const actors = list(value, 128, 1).map(raw => {
    const a = record(raw, ["actorId", "sources", "entries"]);
    const sources = list(a.sources, 128, 1).map((rawSource): Actor["sources"][number] => {
      const s = record(rawSource, ["id", "kind"]);
      if (s.kind !== "authored-baseline" && s.kind !== "prior-setting") return invalid();
      return { id: id(s.id), kind: s.kind };
    });
    distinct(sources.map(s => s.id));
    const entries = list(a.entries, 64, 1).map(e => parseEntry(e, new Set(sources.map(s => s.id))));
    distinct(entries.map(e => e.id));
    if (!entries.some(e => e.kind === "identity")) invalid();
    return { actorId: text(a.actorId, 160), sources, entries };
  });
  distinct(actors.map(a => a.actorId));
  return actors;
}
export function fragment(actorId: string, entry: Entry): ContextFragment {
  const identity = entry.kind === "identity";
  const label = identity ? `Identity (${entry.section})` : entry.kind === "epistemic"
    ? `Epistemic state (status=${entry.status}, confidence=${entry.confidence}; this is the actor's judgment, not objective fact)`
    : entry.kind === "social" ? `Social model of ${entry.targetId} (actor's own interpretation)` : "Belief (actor's interpretation)";
  return { id: entry.id, revision: String(entry.version), audience: { kind: "actor", actorId }, stability: identity ? "stable" : "long-term", priority: identity ? 100 : entry.kind === "social" ? 80 : 70, required: identity, text: `${label}: ${entry.text}` };
}

export const characterCif: PluginModule = {
  id: "character-cif", version: "1.0.0", inject: [DOMAIN_REGISTRY], provides: [COGNITION_SOURCE],
  apply(ctx, config) {
    const actors = parseActors(record(config, ["actors"]).actors);
    const domain = domainRegistry(ctx).register({ namespace: "cognition", initial: { schemaVersion: 1, actors }, commands: {}, reducers: {} });
    ctx.effect(() => domain.dispose);
    const source: ContextSourceV1 = { read(query) {
      if (query.scope !== "actor" || !query.visibleCharacterIds.includes(query.actorId)) throw Error("cif_actor_unavailable");
      // Read the committed snapshot, not a captured copy of profile configuration.
      const state = record(domain.read(), ["schemaVersion", "actors"]);
      if (state.schemaVersion !== 1) throw Error("cif_schema_incompatible");
      const actor = parseActors(state.actors).find(a => a.actorId === query.actorId);
      if (!actor) throw Error("cif_actor_unavailable");
      return actor.entries.map(e => fragment(actor.actorId, e));
    } };
    ctx.provide(COGNITION_SOURCE, source);
  },
};
