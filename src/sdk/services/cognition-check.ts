import type { EvidenceRecord } from "./evidence.ts";
import type { DailyMemory } from "./daily-memory.ts";
export const COGNITION_CHECK_V1 = "world.cognition-check.v1";
export const COGNITION_REVIEW_V1 = "world.cognition-review.v1";
export const COGNITION_COMMIT = "cognition.review";
export type EvidenceGroup = { id: string; description: string; capacity: number };
export type CheckPolicy = { actorId: string; targetId: string; threshold: number; groups: EvidenceGroup[] };
export type Impact = { targetId: string; groupId: string; evidenceId: string; direction: "support" | "oppose"; diagnosticity: number; credibility: number; novelty: number; reason: string };
export type KnowledgeClaim = { evidenceId: string; quote: string };
export type Assessment = { impacts: Impact[]; knowledge: KnowledgeClaim[] };
export type Revision = { targetId: string; text: string | null };
export type CheckRequest = { actorId: string; day: number; evidenceIds: string[] };
export type CheckLedger = { groups: Record<string, { support: number; oppose: number }>; support: number; opposition: number };
export type CheckTarget = { id: string; kind: "epistemic" | "social" | "belief"; text: string; version: number; policy: CheckPolicy; ledger: CheckLedger };
export type ReviewBrief = { actorId: string; day: number; identity: string[]; targets: CheckTarget[]; evidence: EvidenceRecord[]; memory: DailyMemory };
export type EligibleRevision = { target: CheckTarget; check: number; evidence: EvidenceRecord[]; reasons: string[] };
export interface CognitionReviewV1 {
  assess(brief: ReviewBrief, signal?: AbortSignal): Promise<unknown>;
  revise(eligible: readonly EligibleRevision[], brief: ReviewBrief, signal?: AbortSignal): Promise<unknown>;
}
export interface CognitionCheckV1 {
  actors(): readonly string[];
  nextDay(actorId: string): number;
  brief(request: CheckRequest): Omit<ReviewBrief, "memory">;
  preview(request: CheckRequest, assessment: Assessment): EligibleRevision[];
  read(actorId: string): readonly CheckTarget[];
}
const invalid = (): never => { throw Error("cognition_candidate_invalid"); };
const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : invalid();
const text = (v: unknown, max: number): string => typeof v === "string" && v.trim() && v.length <= max ? v : invalid();
const unit = (v: unknown): number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : invalid();
const list = (v: unknown, max: number): unknown[] => Array.isArray(v) && v.length <= max ? v : invalid();
export function parseAssessment(v: unknown): Assessment {
  const p = obj(v);
  if (Object.keys(p).length !== 2) invalid();
  return { impacts: list(p.impacts, 256).map(v => {
    const i = obj(v);
    if (Object.keys(i).length !== 8 || (i.direction !== "support" && i.direction !== "oppose")) return invalid();
    return { targetId: text(i.targetId, 160), groupId: text(i.groupId, 160), evidenceId: text(i.evidenceId, 1000), direction: i.direction, diagnosticity: unit(i.diagnosticity), credibility: unit(i.credibility), novelty: unit(i.novelty), reason: text(i.reason, 500) };
  }), knowledge: list(p.knowledge, 32).map(v => {
    const k = obj(v);
    if (Object.keys(k).length !== 2) invalid();
    return { evidenceId: text(k.evidenceId, 1000), quote: text(k.quote, 400) };
  }) };
}
export function parseRevisions(v: unknown): Revision[] {
  return list(v, 64).map(v => {
    const r = obj(v); if (Object.keys(r).length !== 2) invalid();
    return { targetId: text(r.targetId, 160), text: r.text === null ? null : text(r.text, 2000) };
  });
}
