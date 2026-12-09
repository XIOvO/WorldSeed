import { object, string, type PluginModule } from "../../sdk/index.ts";
import type { EventMetadataProjectorV1 } from "../../sdk/services/evidence-events.ts";
import { EVIDENCE_OCCURRENCE_V1, type EvidenceOccurrenceV1 } from "../../sdk/services/evidence-occurrence.ts";
import { WORLD_SCHEDULE_V1, type WorldScheduleV1 } from "../../sdk/services/schedule.ts";

const daySeconds = 86_400;
export const NPC_TRAVEL_METADATA = "world.evidence-metadata.npc-travel.v1";
export const npcTravelEvents = ["move.npc-departed", "move.npc-arrived"] as const;

export const npcTravelMetadata: PluginModule = {
  id: "evidence-npc-travel", version: "1.0.0", inject: [], provides: [NPC_TRAVEL_METADATA],
  apply(ctx, config) {
    if (config !== null) throw Error("npc_travel_metadata_config_invalid");
    ctx.provide(NPC_TRAVEL_METADATA, {
      project(event) {
        if (event.type !== "move.npc-departed" && event.type !== "move.npc-arrived") throw Error("npc_travel_event_invalid");
        const payload = object(event.payload);
        const actorId = string(payload.actor);
        return {
          location: string(event.type === "move.npc-departed" ? payload.from : payload.to),
          participants: [{ kind: "actor", actorId }],
          audience: [actorId],
        };
      },
    } satisfies EventMetadataProjectorV1);
  },
};

export const scheduledEvidenceOccurrence: PluginModule = {
  id: "scheduled-evidence-occurrence", version: "1.0.0", inject: [WORLD_SCHEDULE_V1], provides: [EVIDENCE_OCCURRENCE_V1],
  apply(ctx, config) {
    if (config !== null) throw Error("scheduled_evidence_occurrence_config_invalid");
    const schedule = ctx.get(WORLD_SCHEDULE_V1) as WorldScheduleV1;
    ctx.provide(EVIDENCE_OCCURRENCE_V1, {
      pending: () => schedule.nextDue() !== null,
      time(event, committed) {
        if (event.type !== "move.npc-departed" && event.type !== "move.npc-arrived") return committed;
        const payload = object(event.payload);
        const second = payload.at;
        const boundary = event.type === "move.npc-departed" ? payload.start : payload.end;
        if (typeof second !== "number" || !Number.isSafeInteger(second) || second < 0 ||
          second > committed.second || second !== boundary) throw Error("npc_travel_time_invalid");
        const day = Math.floor(second / daySeconds) + 1;
        const date = new Date(committed.date + "T00:00:00Z");
        date.setUTCDate(date.getUTCDate() + day - committed.day);
        const time = new Date((second % daySeconds) * 1000).toISOString().slice(11, 19);
        return { second, day, date: date.toISOString().slice(0, 10), time };
      },
    } satisfies EvidenceOccurrenceV1);
  },
};
