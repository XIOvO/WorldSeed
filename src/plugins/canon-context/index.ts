import { object, string, type PluginModule } from "../../sdk/index.ts";
import type { ContextSourceV1, ContextFragment } from "../../sdk/services/context.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../../sdk/services/evidence-events.ts";

export const CANON_CONTEXT = "world.context-source.canon.v1";

export const BOUND_COGNITION = "world.context-source.canon-actor.v1";

// A requester may have an authored brief but no CIF in this single-character release.
export function scopedCognition(service: string): PluginModule {
  return {
    id: "canon-actor", version: "1.0.0", inject: [service], provides: [BOUND_COGNITION],
    apply(ctx, config) {
      const actor = string(object(config).actor);
      const cognition = ctx.get(service) as ContextSourceV1;
      ctx.provide(BOUND_COGNITION, {
        read(query) {
          return query.scope === "actor" && query.actorId === actor ? cognition.read(query) : [];
        },
      } satisfies ContextSourceV1);
    },
  };
}

/** No source file, GM notes or catalogue text lookup is available to the provider. */
export const canonContext: PluginModule = {
  id: "canon-context", version: "1.0.0", inject: [EVIDENCE_V2], provides: [CANON_CONTEXT],
  apply(ctx, config) {
    const settings = object(config);
    const actorId = string(settings.actor), revision = string(settings.revision);
    const evidence = ctx.get(EVIDENCE_V2) as EventEvidenceV2;
    if (!Array.isArray(settings.facts) || settings.facts.length > 32) throw Error("canon_context_invalid");
    const facts = settings.facts.map((row, i): ContextFragment => ({
      id: "setting-" + i, text: string(object(row).text), revision,
      audience: { kind: "actor", actorId }, stability: "long-term", priority: 42, required: false,
    }));
    const request = settings.request === null ? null : string(settings.request);
    ctx.provide(CANON_CONTEXT, {
      read(query) {
        if (query.scope !== "actor" || query.actorId !== actorId || !query.visibleCharacterIds.includes(actorId)) return [];
        const result = structuredClone(facts);
        if (!request) return result;
        // Only the actual request as heard. No original outcome, completion or acceptance is implied.
        const heard = evidence.read(actorId).findLast(e => e.sourceType === "commission.received" &&
          e.audience.includes(actorId) && object(e.payload).id === request && object(e.payload).member === actorId);
        if (heard) result.push({
          id: "received-request", revision: String(heard.sourceSequence), audience: { kind: "actor", actorId },
          stability: "dynamic", priority: 75, required: false,
          text: JSON.stringify({ type: "request-heard", request: string(object(heard.payload).request) }),
        });
        return result;
      },
    } satisfies ContextSourceV1);
  },
};
