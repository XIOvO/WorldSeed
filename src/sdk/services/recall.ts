import type { EvidenceRecord } from "./evidence.ts";

export const PENDING_MEMORY_V1 = "world.memory-pending.v1";
export const RETRIEVAL_V1 = "world.memory-retrieval.v1";
export const LEXICAL_SOURCE_V1 = "world.memory-candidate.lexical.v1";
export const RECALL_CONTEXT_V1 = "world.context-source.recall.v1";
export interface PendingMemoryV1 {
  read(actorId: string): { day: number | null; evidence: readonly EvidenceRecord[] };
}
export type RecallKind = "entry" | "diary" | "evidence";
export interface RecallDocument {
  id: string; kind: RecallKind; day: number | null; content: string;
  importance: number; cues: readonly string[]; evidenceIds: readonly string[];
  sourceSequence?: number;
}
export interface RecallQuery {
  actorId: string; text: string; location: string; visibleCharacterIds: readonly string[];
  /** Explicit filters are optional; no natural language inference required by this contract. */
  day?: number; overview?: boolean;
}
export interface CandidateSourceV1 {
  rank(query: Readonly<RecallQuery>, documents: readonly RecallDocument[], limit: number): readonly { id: string; relevance: number }[];
}
export interface ActivatedMemory { document: RecallDocument; relevance: number; activation: number; reason: "matched" | "recent-evidence" | "date-overview"; }
export interface RetrievalV1 { recall(query: Readonly<RecallQuery>): readonly ActivatedMemory[]; }
