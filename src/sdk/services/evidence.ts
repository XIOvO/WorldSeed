import type { Event } from "../index.ts";

export const EVIDENCE_V1 = "world.evidence.v1";
export const EVIDENCE_DELIVER = "evidence.deliver";
/** A statement is evidence of speech, never proof of its asserted proposition. */
export type EvidenceSpeaker = { kind: "player" } | { kind: "actor"; actorId: string };
export type EvidenceDraft = { recipientId: string; slot: string; kind: "utterance"; speaker: EvidenceSpeaker; text: string; location: string };
export type EvidenceRecord = EvidenceDraft & { id: string; sourceSequence: number; sourceType: string; sourceCommandId: string };
export interface EvidenceProjectorV1 { project(event: Readonly<Event>): readonly EvidenceDraft[]; }
export interface EvidenceProjectorBinding { service: string; eventType: string; }
/** Trusted, actor-scoped read; no model or UI gets this service or a write handle. */
export interface EvidenceV1 {
  cursor(): number;
  supports(eventType: string): boolean;
  read(actorId: string): readonly EvidenceRecord[];
}
