import { object, type PluginModule } from "../../sdk/index.ts";
import type { EventMetadataProjectorV1 } from "../../sdk/services/evidence-events.ts";
import type { EvidenceProjectorV1 } from "../../sdk/services/evidence.ts";
import type { PhoneMessage } from "../../sdk/services/phone.ts";

export const PHONE_META = "world.evidence-metadata.phone.v1";
export const PHONE_QUOTES = "world.evidence-projector.phone.v1";
export const phoneEvidence: PluginModule = {
  id: "phone-evidence", version: "1.0.0", inject: [], provides: [PHONE_META, PHONE_QUOTES],
  apply(ctx) {
    ctx.provide(PHONE_META, { project(event) {
      const { audience, actor } = object(event.payload) as PhoneMessage;
      if (["phone.published","phone.commented","phone.liked"].includes(event.type)) {
        if (!Array.isArray(audience) || actor!==null && !audience.includes(actor)) throw Error("phone_audience_invalid");
        return { location:null, audience, participants:actor===null?[{kind:"player"}]:[{kind:"actor",actorId:actor}] };
      }
      if (event.type !== "phone.posted" || !Array.isArray(audience) || !audience.length ||
          (actor !== null && !audience.includes(actor))) throw Error("phone_audience_invalid");
      return { location: null, audience, participants: [
        { kind: "player" }, ...audience.map(actorId => ({ kind: "actor" as const, actorId })),
      ] };
    } } satisfies EventMetadataProjectorV1);
    ctx.provide(PHONE_QUOTES, { project(event) {
      const { audience, actor, text } = object(event.payload) as PhoneMessage;
      if ("stickerLabel" in object(event.payload)) return [];
      return actor !== null ? [] : audience.map(recipientId => ({
        recipientId, slot: "phone", kind: "utterance" as const, speaker: { kind: "player" as const }, text, location: "手机",
      }));
    } } satisfies EvidenceProjectorV1);
  },
};
