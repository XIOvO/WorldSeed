import type {EventEvidenceRecord} from "./evidence-events.ts";
import type {DailyBrief,DailyMemoryV2} from "./daily-memory.ts";
import type {CheckRequest,EligibleRevision} from "./cognition-check.ts";
import type {CognitionCheckV2,IdentityBrief,IdentityEligible,IdentityAssessment,IdentityProposal} from "./identity-check.ts";

export const DAILY_MEMORY_V3="world.memory.v3",DAILY_GENERATOR_V3="world.memory-generator.v3",PENDING_MEMORY_V2="world.memory-pending.v2";
export const COGNITION_CHECK_V4="world.cognition-check.v4",COGNITION_REVIEW_V4="world.cognition-review.v4",IDENTITY_AUDIT_V3="world.identity-audit.v3";
export const EVIDENCE_QUOTES_V1="world.evidence-quotes.v1";
export type EventDailyBrief=Omit<DailyBrief,"evidence">&{evidence:EventEvidenceRecord[]};
export interface EventDailyMemory extends Omit<DailyMemoryV2,"plan"> {plan(actorId:string,range:Parameters<DailyMemoryV2["plan"]>[1]):EventDailyBrief;}
export interface EventDailyGenerator {fits(brief:EventDailyBrief):boolean;generate(brief:EventDailyBrief,signal?:AbortSignal):Promise<unknown>;}
export interface EventPendingMemory {read(actorId:string):{day:number|null;evidence:readonly EventEvidenceRecord[]};}
/** Literal quote extraction is a domain-provided projection, not an interpretation of arbitrary payload. */
export interface EvidenceQuotesV1 {playerStatements(record:Readonly<EventEvidenceRecord>,actorId:string):readonly string[];}
export type EventReviewEvidence=EventEvidenceRecord&{literalPlayerStatements:readonly string[]};
export type EventIdentityBrief=Omit<IdentityBrief,"evidence">&{evidence:EventReviewEvidence[]};
export type EventEligibleRevision=Omit<EligibleRevision,"evidence">&{evidence:EventReviewEvidence[]};
export type EventIdentityEligible=Omit<IdentityEligible,"evidence">&{evidence:EventReviewEvidence[]};
export interface EventCognitionCheck extends Omit<CognitionCheckV2,"brief"|"preview"> {brief(request:CheckRequest):Omit<EventIdentityBrief,"memory">;preview(request:CheckRequest,assessment:IdentityAssessment):{l2:EventEligibleRevision[];identity:EventIdentityEligible[]};}
export interface EventCognitionReview {assess(brief:EventIdentityBrief,signal?:AbortSignal):Promise<unknown>;revise(eligible:readonly EventEligibleRevision[],brief:EventIdentityBrief,signal?:AbortSignal):Promise<unknown>;proposeIdentityBatch(eligible:readonly EventIdentityEligible[],brief:EventIdentityBrief,signal?:AbortSignal):Promise<unknown>;}
export interface EventIdentityAuditor {auditBatch(eligible:readonly EventIdentityEligible[],proposals:readonly IdentityProposal[],brief:EventIdentityBrief,signal?:AbortSignal):Promise<unknown>;}
