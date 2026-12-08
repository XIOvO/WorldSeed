import { DOMAIN_REGISTRY, domainRegistry, object, type Event, type Json, type PluginModule } from "../../sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { EVIDENCE_DELIVER, EVIDENCE_V1, type EvidenceDraft, type EvidenceProjectorBinding, type EvidenceProjectorV1, type EvidenceRecord, type EvidenceV1 } from "../../sdk/services/evidence.ts";

type State = { schemaVersion: 1; cursor: number; records: EvidenceRecord[] };
function invalid(): never { throw Error("evidence_invalid"); }
function bounded(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) return invalid();
  return value;
}
function sequence(value: unknown, min = 1): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) return invalid();
  return value;
}
function state(value: Json): State {
  const s = object(value);
  if (s.schemaVersion !== 1 || !Array.isArray(s.records)) return invalid();
  return { schemaVersion: 1, cursor: sequence(s.cursor, 0), records: s.records as unknown as EvidenceRecord[] };
}
function event(value: Json): Event {
  const v = object(value);
  if (Object.keys(v).length !== 4 || !Object.hasOwn(v, "payload")) return invalid();
  return { sequence: sequence(v.sequence), commandId: bounded(v.commandId, 1000), type: bounded(v.type, 160), payload: v.payload };
}
function normalizeDraft(value: EvidenceDraft, source: Event): EvidenceRecord {
  if (!value || value.kind !== "utterance" || !value.speaker) return invalid();
  const recipientId = bounded(value.recipientId, 160), slot = bounded(value.slot, 160);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(slot)) return invalid();
  const speaker = value.speaker.kind === "player" ? { kind: "player" as const } : value.speaker.kind === "actor" ? { kind: "actor" as const, actorId: bounded(value.speaker.actorId, 160) } : invalid();
  return { id: JSON.stringify([source.sequence, recipientId, slot]), recipientId, slot, kind: "utterance", speaker, text: bounded(value.text, 4000), location: bounded(value.location, 160), sourceSequence: source.sequence, sourceType: source.type, sourceCommandId: source.commandId };
}

/** Event routing stays in profile and independent projector services, not Kernel or Memory. */
export function evidenceStore(bindings: readonly EvidenceProjectorBinding[]): PluginModule {
  const sources = bindings.map(b => ({ service: b.service, eventType: b.eventType }));
  return { id: "evidence", version: "1.0.0", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, ...new Set(sources.map(s => s.service))], provides: [EVIDENCE_V1],
    apply(ctx, config) {
      if (!sources.length || sources.length > 32 || new Set(sources.map(s => s.eventType)).size !== sources.length || sources.some(s => !/^world\.evidence-projector\.[a-z0-9-]+\.v1$/.test(s.service) || !/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(s.eventType) || s.eventType.startsWith("evidence.")) || JSON.stringify(object(config).sources) !== JSON.stringify(sources)) throw Error("evidence_config_invalid");
      const projectors = new Map(sources.map(s => [s.eventType, ctx.get(s.service) as EvidenceProjectorV1]));
      const domain = domainRegistry(ctx).register({ namespace: "evidence", initial: { schemaVersion: 1, cursor: 0, records: [] }, commands: {}, reducers: {
        "evidence.delivered": (current, payload) => {
          const s = state(current), p = object(payload), cursor = sequence(p.sourceSequence);
          if (cursor <= s.cursor || !Array.isArray(p.records)) throw Error("evidence_out_of_order");
          return { schemaVersion: 1, cursor, records: [...s.records, ...p.records] };
        },
      } });
      ctx.effect(() => domain.dispose);
      const prepared = ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
      const dispose = prepared.register(EVIDENCE_DELIVER, (current, request, candidate) => {
        if (candidate !== null) throw Error("evidence_candidate_forbidden");
        const source = event(request), s = state(current);
        if (source.sequence <= s.cursor) throw Error("evidence_out_of_order");
        const projector = projectors.get(source.type);
        if (!projector) throw Error("evidence_source_unsupported");
        const drafts = projector.project(source);
        if (!Array.isArray(drafts) || drafts.length > 256) return invalid();
        const records = drafts.map(draft => normalizeDraft(draft, source));
        if (new Set(records.map(r => r.id)).size !== records.length) throw Error("evidence_duplicate_record");
        return [{ type: "evidence.delivered", payload: { sourceSequence: source.sequence, records } }];
      });
      ctx.effect(() => dispose);
      const service: EvidenceV1 = {
        cursor: () => state(domain.read()).cursor,
        supports: eventType => projectors.has(eventType),
        read: actorId => { const recipient = bounded(actorId, 160); return state(domain.read()).records.filter(r => r.recipientId === recipient); },
      };
      ctx.provide(EVIDENCE_V1, service);
    },
  };
}
