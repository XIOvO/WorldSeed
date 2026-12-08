import type { CognitionCheckV2, CognitionReviewV2, IdentityBrief, IdentityEligible, IdentityProposal } from "./identity-check.ts";
import { parseIdentityProposal } from "./identity-check.ts";
export const COGNITION_CHECK_V3 = "world.cognition-check.v3";
export const COGNITION_REVIEW_V3 = "world.cognition-review.v3";
export const IDENTITY_AUDIT_V2 = "world.identity-audit.v2";
export const IDENTITY_BATCH_COMMIT = "cognition.review-v3";
export type CognitionCheckV3 = CognitionCheckV2;
export interface CognitionReviewV3 extends Omit<CognitionReviewV2, "proposeIdentity"> {
  proposeIdentityBatch(eligible: readonly IdentityEligible[], brief: IdentityBrief, signal?: AbortSignal): Promise<unknown>;
}
export type JointAudit = { items: { targetId: string; version: number; text: string }[]; necessity: boolean; evidence: boolean; continuity: boolean; minimality: boolean; reason: string };
export interface IdentityBatchAuditorV2 {
  auditBatch(eligible: readonly IdentityEligible[], proposals: readonly IdentityProposal[], brief: IdentityBrief, signal?: AbortSignal): Promise<unknown>;
}
const fail = (): never => { throw Error("identity_candidate_invalid"); };
const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : fail();
const str = (v: unknown, max: number): string => typeof v === "string" && v.trim() && v.length <= max ? v : fail();
const bool = (v: unknown) => typeof v === "boolean" ? v : fail();
export function parseIdentityBatch(v: unknown): IdentityProposal[] {
  if (!Array.isArray(v) || v.length > 3) return fail();
  const rows = v.map(parseIdentityProposal); if (new Set(rows.map(r => r.targetId)).size !== rows.length) fail(); return rows;
}
export function parseJointAudit(v: unknown): JointAudit {
  const a = record(v); if (Object.keys(a).length !== 6 || !Array.isArray(a.items) || !a.items.length || a.items.length > 3) return fail();
  const items = a.items.map(v => { const i = record(v); if (Object.keys(i).length !== 3 || typeof i.version !== "number" || !Number.isSafeInteger(i.version) || i.version < 1) return fail(); return { targetId: str(i.targetId, 160), version: i.version, text: str(i.text, 2000) }; });
  if (new Set(items.map(i => i.targetId)).size !== items.length) fail();
  return { items, necessity: bool(a.necessity), evidence: bool(a.evidence), continuity: bool(a.continuity), minimality: bool(a.minimality), reason: str(a.reason, 1000) };
}
export const jointApproved = (a: JointAudit) => a.necessity && a.evidence && a.continuity && a.minimality;
