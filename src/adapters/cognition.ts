import type { WorldProfile } from "../sdk/index.ts";
import { COGNITION_CHECK_V1, COGNITION_REVIEW_V1, COGNITION_COMMIT, parseAssessment, parseRevisions, type CognitionCheckV1, type CognitionReviewV1, type ReviewBrief } from "../sdk/services/cognition-check.ts";
import { DAILY_MEMORY_V2, type DailyMemoryV2 } from "../sdk/services/daily-memory.ts";
import { EVIDENCE_V1, type EvidenceV1 } from "../sdk/services/evidence.ts";
import { ModelError } from "../sdk/services/model-error.ts";
import type { TurnRequest, TurnV1 } from "../sdk/services/turn.ts";
import type { EvidenceHost } from "./evidence.ts";
import { closedDays, endMemoryDay, openDailyMemoryWorld, runDailyMemoryTurn } from "./daily-memory.ts";
import { COGNITION_CHECK_V2, COGNITION_REVIEW_V2, IDENTITY_AUDIT_V1, IDENTITY_COMMIT, parseIdentityAssessment, parseIdentityProposal, parseIdentityAudit, identityApproved, type CognitionCheckV2, type CognitionReviewV2, type IdentityAuditorV1, type IdentityBrief } from "../sdk/services/identity-check.ts";
import { COGNITION_CHECK_V3, COGNITION_REVIEW_V3, IDENTITY_AUDIT_V2, IDENTITY_BATCH_COMMIT, parseIdentityBatch, parseJointAudit, jointApproved, type CognitionCheckV3, type CognitionReviewV3, type IdentityBatchAuditorV2 } from "../sdk/services/identity-batch.ts";
import {EVIDENCE_V2,type EventEvidenceV2} from "../sdk/services/evidence-events.ts";
import { EVIDENCE_OCCURRENCE_V1 } from "../sdk/services/evidence-occurrence.ts";
import {COGNITION_CHECK_V4,COGNITION_REVIEW_V4,IDENTITY_AUDIT_V3,DAILY_MEMORY_V3,type EventCognitionCheck,type EventCognitionReview,type EventIdentityAuditor,type EventDailyMemory,type EventIdentityBrief} from "../sdk/services/event-consumers.ts";
import type {IdentityAssessment,IdentityProposal} from "../sdk/services/identity-check.ts";

/** The joint candidate/audit workflow is independent of the evidence representation. */
async function batchCandidate<B,L extends {target:{id:string}},I extends {target:{id:string;text:string;policy:{anchors:string[]}}}>(brief:B,hasEvidence:boolean,preview:(assessment:IdentityAssessment)=>{l2:L[];identity:I[]},reviewer:{assess(b:B,s?:AbortSignal):Promise<unknown>;revise(e:readonly L[],b:B,s?:AbortSignal):Promise<unknown>;proposeIdentityBatch(e:readonly I[],b:B,s?:AbortSignal):Promise<unknown>},auditor:{auditBatch(e:readonly I[],p:readonly IdentityProposal[],b:B,s?:AbortSignal):Promise<unknown>},signal?:AbortSignal){
  const assessment=hasEvidence?parseIdentityAssessment(await reviewer.assess(structuredClone(brief),signal)):{l2:{impacts:[],knowledge:[]},identityImpacts:[]};
  const eligible=preview(assessment),revisions=eligible.l2.length?parseRevisions(await reviewer.revise(structuredClone(eligible.l2),structuredClone(brief),signal)):[],proposals=eligible.identity.length?parseIdentityBatch(await reviewer.proposeIdentityBatch(structuredClone(eligible.identity),structuredClone(brief),signal)):[];
  if(proposals.length!==eligible.identity.length||proposals.some(p=>{const t=eligible.identity.find(e=>e.target.id===p.targetId)?.target;return !t||(p.text!==null&&(p.text===t.text||!t.policy.anchors.every(a=>p.text!.includes(a))));}))throw Error("identity_revision_forbidden");
  const changes=proposals.filter(p=>p.text!==null),audit=changes.length?parseJointAudit(await auditor.auditBatch(structuredClone(eligible.identity),structuredClone(proposals),structuredClone(brief),signal)):null;
  return {candidate:{assessment,revisions,identity:proposals,audit},revised:revisions.filter(r=>r.text!==null).length+(audit&&jointApproved(audit)?changes.length:0)};
}

/** Trusted app derives the one closed date and its sources from committed L1, never from model input. */
export async function reviewCognition(host: EvidenceHost, signal?: AbortSignal) {
  const eventCheck=host.service<EventCognitionCheck>(COGNITION_CHECK_V4);if(eventCheck)return reviewEventCognition(host,eventCheck,signal);
  const result = { processed: 0, revised: 0, failures: [] as { actorId: string; day: number; reason: string }[] };
  const batch = host.service<CognitionCheckV3>(COGNITION_CHECK_V3);
  const identity = batch ?? host.service<CognitionCheckV2>(COGNITION_CHECK_V2);
  const cognition = identity ?? host.service<CognitionCheckV1>(COGNITION_CHECK_V1);
  if (!cognition) return result;
  const memory = host.service<DailyMemoryV2>(DAILY_MEMORY_V2)!, reviewer = host.service<CognitionReviewV1>(COGNITION_REVIEW_V1), evidence = host.service<EvidenceV1>(EVIDENCE_V1);
  const reviewerV2 = identity ? host.service<CognitionReviewV2>(COGNITION_REVIEW_V2) : undefined, auditor = identity ? host.service<IdentityAuditorV1>(IDENTITY_AUDIT_V1) : undefined;
  const reviewerV3 = batch ? host.service<CognitionReviewV3>(COGNITION_REVIEW_V3) : undefined, jointAuditor = batch ? host.service<IdentityBatchAuditorV2>(IDENTITY_AUDIT_V2) : undefined;
  if (!memory || !evidence || (batch ? !reviewerV3 || !jointAuditor : identity ? !reviewerV2 || !auditor : !reviewer)) throw Error("cognition_dependencies_missing");
  const ranges = closedDays(host);
  const safe = new Set(["cognition_check_invalid", "cognition_candidate_invalid", "cognition_evidence_invalid", "cognition_revision_forbidden", "cognition_day_stale", "cognition_capacity", "prepared_stale", "prepared_expired", "prepared_cancelled", "cognition_input_too_large", "identity_candidate_invalid", "identity_target_forbidden", "identity_revision_forbidden", "cognition_math_invalid"]);
  for (const actorId of cognition.actors()) {
    if (signal?.aborted) break;
    const day = cognition.nextDay(actorId);
    if (!memory.actors().includes(actorId) || memory.nextDay(actorId) <= day) continue;
    try {
      const saved = memory.read(actorId).find(d => d.day === day);
      if (saved && saved.actorId !== actorId) throw Error("cognition_evidence_invalid");
      const range = ranges[day - 1];
      if (!range || evidence.cursor() < range.evidenceThrough) continue;
      // An L1 omission must not silently prevent a diagnostically important experience
      // from affecting cognition. The closed day and audience, not the summary, delimit input.
      const evidenceIds = evidence.read(actorId).filter(e => e.recipientId === actorId && e.sourceSequence > range.after && e.sourceSequence < range.through).map(e => e.id);
      const allowed = new Set(evidenceIds);
      if (saved?.entries.some(e => e.evidenceIds.some(id => !allowed.has(id)))) throw Error("cognition_evidence_invalid");
      const request = { actorId, day, evidenceIds };
      const brief: ReviewBrief = { ...cognition.brief(request), memory: saved ?? { actorId, day, entries: [], summary: "" } };
      const prepared = host.prepare({ id: `cognition:${JSON.stringify([actorId, day])}`, type: batch ? IDENTITY_BATCH_COMMIT : identity ? IDENTITY_COMMIT : COGNITION_COMMIT, payload: request }, signal);
      if (prepared.kind === "committed") continue;
      try {
        if (batch) {
          const b: IdentityBrief = { ...batch.brief(request), memory: brief.memory };
          const settled=await batchCandidate(b,evidenceIds.length>0,a=>batch.preview(request,a),reviewerV3!,jointAuditor!,signal);
          host.executePrepared(prepared.ticket,settled.candidate);result.processed++;result.revised+=settled.revised;
        } else if (identity) {
          const b: IdentityBrief = { ...identity.brief(request), memory: brief.memory };
          const assessment = evidenceIds.length ? parseIdentityAssessment(await reviewerV2!.assess(structuredClone(b), signal)) : { l2: { impacts: [], knowledge: [] }, identityImpacts: [] };
          const eligible = identity.preview(request, assessment);
          const revisions = eligible.l2.length ? parseRevisions(await reviewerV2!.revise(structuredClone(eligible.l2), structuredClone(b), signal)) : [];
          const proposal = eligible.identity.length ? parseIdentityProposal(await reviewerV2!.proposeIdentity(structuredClone(eligible.identity[0]), structuredClone(b), signal)) : null;
          const target = eligible.identity[0]?.target;
          if (proposal && (proposal.targetId !== target?.id || (proposal.text !== null && !target.policy.anchors.every(a => proposal.text!.includes(a))))) throw Error("identity_revision_forbidden");
          const audit = proposal?.text ? parseIdentityAudit(await auditor!.audit(structuredClone(eligible.identity[0]), structuredClone(proposal), structuredClone(b), signal)) : null;
          host.executePrepared(prepared.ticket, { assessment, revisions, identity: proposal, audit });
          result.processed++; result.revised += revisions.filter(r => r.text !== null).length + (audit && identityApproved(audit) ? 1 : 0);
        } else {
          const assessment = evidenceIds.length ? parseAssessment(await reviewer!.assess(structuredClone(brief), signal)) : { impacts: [], knowledge: [] };
          const eligible = (cognition as CognitionCheckV1).preview(request, assessment);
          const revisions = eligible.length ? parseRevisions(await reviewer!.revise(structuredClone(eligible), structuredClone(brief), signal)) : [];
          host.executePrepared(prepared.ticket, { assessment, revisions });
          result.processed++; result.revised += revisions.filter(r => r.text !== null).length;
        }
      } finally { try { host.cancelPrepared(prepared.ticket); } catch { /* already closed */ } }
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      result.failures.push({ actorId, day, reason: error instanceof ModelError ? error.code : safe.has(code) ? code : "cognition_review_failed" });
    }
  }
  return result;
}
/** Same prepared batch and owner rules, new factual input contract. */
async function reviewEventCognition(host:EvidenceHost,cognition:EventCognitionCheck,signal?:AbortSignal){
  const result={processed:0,revised:0,failures:[] as {actorId:string;day:number;reason:string}[]};
  const memory=host.service<EventDailyMemory>(DAILY_MEMORY_V3),evidence=host.service<EventEvidenceV2>(EVIDENCE_V2),reviewer=host.service<EventCognitionReview>(COGNITION_REVIEW_V4),auditor=host.service<EventIdentityAuditor>(IDENTITY_AUDIT_V3);
  if(!memory||!evidence||!reviewer||!auditor)throw Error("cognition_dependencies_missing");
  const usesOccurrence = Boolean(host.service(EVIDENCE_OCCURRENCE_V1));
  const ranges=closedDays(host,true),safe=new Set(["cognition_check_invalid","cognition_candidate_invalid","cognition_evidence_invalid","cognition_revision_forbidden","cognition_day_stale","cognition_capacity","prepared_stale","prepared_cancelled","prepared_expired","cognition_input_too_large","identity_candidate_invalid","identity_target_forbidden","identity_revision_forbidden","cognition_math_invalid"]);
  for(const actorId of cognition.actors()){
    if(signal?.aborted)break;const day=cognition.nextDay(actorId);if(!memory.actors().includes(actorId)||memory.nextDay(actorId)<=day)continue;
    try{const range=ranges[day-1];if(!range||evidence.cursor()<range.evidenceThrough)continue;
      const saved = memory.read(actorId).find(d => d.day === day);
      const records = evidence.read(actorId).filter(e => usesOccurrence
        ? e.time?.day === day && e.sourceSequence <= range.evidenceThrough
        : e.sourceSequence > range.after && e.sourceSequence < range.through);
      if(records.some(e=>!e.audience.includes(actorId)||e.time?.day!==day)||saved&&saved.actorId!==actorId)throw Error("cognition_evidence_invalid");
      const evidenceIds=records.map(e=>e.id),allowed=new Set(evidenceIds);if(saved?.entries.some(e=>e.evidenceIds.some(id=>!allowed.has(id))))throw Error("cognition_evidence_invalid");
      const request={actorId,day,evidenceIds},brief:EventIdentityBrief={...cognition.brief(request),memory:saved??{actorId,day,entries:[],summary:""}};
      const prepared=host.prepare({id:`cognition:${JSON.stringify([actorId,day])}`,type:IDENTITY_BATCH_COMMIT,payload:request},signal);if(prepared.kind==="committed")continue;
      try{const settled=await batchCandidate(brief,evidenceIds.length>0,a=>cognition.preview(request,a),reviewer,auditor,signal);
        host.executePrepared(prepared.ticket,settled.candidate);result.processed++;result.revised+=settled.revised;
      }finally{try{host.cancelPrepared(prepared.ticket);}catch{/* host closed */}}
    }catch(error){const code=error instanceof Error?error.message:"";result.failures.push({actorId,day,reason:error instanceof ModelError?error.code:safe.has(code)?code:"cognition_review_failed"});}
  }
  return result;
}
export async function openCognitionWorld(profile: WorldProfile, path = ":memory:", signal?: AbortSignal) {
  const opened = await openDailyMemoryWorld(profile, path, signal);
  try { return { ...opened, cognition: await reviewCognition(opened.host, signal) }; }
  catch (error) { await opened.host.close(); throw error; }
}
export async function runCognitionTurn(host: EvidenceHost, turn: TurnV1, request: TurnRequest, signal?: AbortSignal) {
  const result = await runDailyMemoryTurn(host, turn, request, signal);
  return { ...result, cognition: await reviewCognition(host, signal) };
}
export async function endCognitionDay(host: Parameters<typeof endMemoryDay>[0], id: string, signal?: AbortSignal) {
  const result = await endMemoryDay(host, id, signal);
  return { ...result, cognition: await reviewCognition(host, signal) };
}
