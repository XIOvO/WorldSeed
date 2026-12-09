import type { Event } from "../index.ts";
import type { EventTime } from "./evidence-events.ts";

export const EVIDENCE_OCCURRENCE_V1 = "world.evidence-occurrence.v1";

export interface EvidenceOccurrenceV1 {
  /** True while an already-due producer may still commit facts for a closed day. */
  pending(): boolean;
  /** Derive occurrence from a committed domain fact and its authoritative replay time. */
  time(event: Readonly<Event>, committed: EventTime): EventTime;
}
