import type { Assessment, CheckLedger, CheckPolicy, CheckRequest, CognitionCheckV1, EligibleRevision, Impact, ReviewBrief, Revision } from "./cognition-check.ts";
import { parseAssessment, parseRevisions } from "./cognition-check.ts";
import type { EvidenceRecord } from "./evidence.ts";
export const COGNITION_CHECK_V2 = "world.cognition-check.v2";
export const COGNITION_REVIEW_V2 = "world.cognition-review.v2";
export const IDENTITY_AUDIT_V1 = "world.identity-audit.v1";
export const IDENTITY_COMMIT = "cognition.review-v2";
export type IdentityPolicy = CheckPolicy & { anchors: string[]; minGroups: number; minDays: number; minSpanDays: number };
export type IdentityTarget = { id: string; kind: "identity"; section: string; text: string; version: number; policy: IdentityPolicy; ledger: CheckLedger };
export type L2Change = { targetId: string; version: number; day: number; before: string; after: string; evidenceIds: string[] };
export type IdentityBrief = ReviewBrief & { identityTargets: IdentityTarget[]; l2Changes: L2Change[] };
export type IdentityAssessment = { l2: Assessment; identityImpacts: Impact[] };
export type IdentityEligible = { target: IdentityTarget; check: number; groups: number; days: number; spanDays: number; evidence: EvidenceRecord[]; reasons: string[] };
export type IdentityPreview = { l2: EligibleRevision[]; identity: IdentityEligible[] };
export type IdentityProposal = { targetId: string; text: string | null };
export type IdentityAudit = { targetId: string; version: number; text: string; necessity: boolean; evidence: boolean; continuity: boolean; minimality: boolean; reason: string };
export interface CognitionCheckV2 extends Omit<CognitionCheckV1, "brief" | "preview"> {
  identity(actorId: string): readonly IdentityTarget[];
  brief(request: CheckRequest): Omit<IdentityBrief, "memory">;
  preview(request: CheckRequest, assessment: IdentityAssessment): IdentityPreview;
}
export interface CognitionReviewV2 {
  assess(brief: IdentityBrief, signal?: AbortSignal): Promise<unknown>;
  revise(eligible: readonly EligibleRevision[], brief: IdentityBrief, signal?: AbortSignal): Promise<unknown>;
  proposeIdentity(eligible: IdentityEligible, brief: IdentityBrief, signal?: AbortSignal): Promise<unknown>;
}
export interface IdentityAuditorV1 {
  audit(eligible: IdentityEligible, proposal: IdentityProposal, brief: IdentityBrief, signal?: AbortSignal): Promise<unknown>;
}
const fail = (): never => { throw Error("identity_candidate_invalid"); };
const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : fail();
const text = (v: unknown, max: number) => typeof v === "string" && v.trim() && v.length <= max ? v : fail();
const bool = (v: unknown) => typeof v === "boolean" ? v : fail();
export function parseIdentityAssessment(v: unknown): IdentityAssessment {
  const p = obj(v); if (Object.keys(p).length !== 2) fail();
  return { l2: parseAssessment(p.l2), identityImpacts: parseAssessment({ impacts: p.identityImpacts, knowledge: [] }).impacts };
}
export function parseIdentityProposal(v: unknown): IdentityProposal {
  return parseRevisions([v])[0];
}
export function parseIdentityAudit(v: unknown): IdentityAudit {
  const a = obj(v);
  if (Object.keys(a).length !== 8 || typeof a.version !== "number" || !Number.isSafeInteger(a.version) || a.version < 1) return fail();
  return { targetId: text(a.targetId, 160), version: a.version, text: text(a.text, 2000), necessity: bool(a.necessity), evidence: bool(a.evidence), continuity: bool(a.continuity), minimality: bool(a.minimality), reason: text(a.reason, 1000) };
}
export function identityApproved(a: IdentityAudit): boolean { return a.necessity && a.evidence && a.continuity && a.minimality; }
export type IdentityCommitCandidate = { assessment: IdentityAssessment; revisions: Revision[]; identity: IdentityProposal | null; audit: IdentityAudit | null };
