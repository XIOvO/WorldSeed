import { object, type Json } from "../../sdk/index.ts";
import type { CheckLedger, EligibleRevision, Impact } from "../../sdk/services/cognition-check.ts";
import type { EvidenceRecord } from "../../sdk/services/evidence.ts";
import type { EventReviewEvidence } from "../../sdk/services/event-consumers.ts";
import type { IdentityAudit, IdentityEligible } from "../../sdk/services/identity-check.ts";
import type { JointAudit } from "../../sdk/services/identity-batch.ts";
import type { Actor } from "./index.ts";
import type { SocialChange } from "./social.ts";

export type AuditedImpact = Impact & {
  sequence: number;
  version: number;
  weight: number;
  effective: number;
  day: number;
};

export type Tracking = CheckLedger & {
  targetId: string;
  impacts: AuditedImpact[];
  revisions: {
    version: number;
    text: string;
    check: number;
    day: number;
    ledger: CheckLedger;
    audit?: IdentityAudit | JointAudit;
  }[];
  identityAudits?: { day: number; audit: IdentityAudit | JointAudit }[];
};

export type EvolvingActor = Actor & {
  nextDay: number;
  tracking: Tracking[];
  activatedAt?: string;
  social?: SocialChange[];
};

export type State = { schemaVersion: 2 | 3 | 4 | 5 | 6; actors: EvolvingActor[] };
export type ReviewEvidence = EvidenceRecord | EventReviewEvidence;
export type AnyEligible = Omit<EligibleRevision, "evidence"> & { evidence: ReviewEvidence[] };
export type AnyIdentityEligible = Omit<IdentityEligible, "evidence"> & { evidence: ReviewEvidence[] };

export interface CifVariant {
  version: string;
  schemaVersion: State["schemaVersion"];
  identityEnabled?: boolean;
  batchEnabled?: boolean;
  boundedProjection?: boolean;
  events?: boolean;
  activationEnabled?: boolean;
  perceived?: boolean;
}

export interface MathOps {
  weight: (m: number, q: number, n: number) => number;
  sat: (w: number, c: number) => number;
  net: (s: number, o: number) => number;
}

export const invalid = (): never => {
  throw Error("cognition_check_invalid");
};

export const readState = (v: Json, schemaVersion: number): State => {
  const s = object(v);
  if (s.schemaVersion !== schemaVersion || !Array.isArray(s.actors)) return invalid();
  return s as unknown as State;
};

export const findActor = (s: State, id: string): EvolvingActor =>
  s.actors.find((a) => a.actorId === id) ?? invalid();

export const validId = (v: unknown): boolean =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(v);

export const bounded = (v: unknown, min: number, max: number): boolean =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

export const saturated = (weight: number, capacity: number): number =>
  -capacity * Math.expm1(-weight / capacity);

export const newTracking = (targetId: string): Tracking => ({
  targetId,
  groups: {},
  support: 0,
  opposition: 0,
  impacts: [],
  revisions: [],
});

export const asJson = (v: unknown): Json => v as Json;
export const policyKey = (actorId: string, targetId: string): string => JSON.stringify([actorId, targetId]);
