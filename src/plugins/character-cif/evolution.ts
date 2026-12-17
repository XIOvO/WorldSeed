import { socialView, type SocialChange } from "./social.ts";
import { PERCEPTION_V1, RECORD_RECOGNITION, type RecognitionUpdate } from "../../sdk/services/perception.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { EVIDENCE_V1, type EvidenceV1, type EvidenceRecord } from "../../sdk/services/evidence.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../../sdk/services/day-clock.ts";
import { COGNITION_CHECK_V1, COGNITION_COMMIT, parseAssessment, parseRevisions, type Assessment, type CheckRequest, type CheckTarget, type CheckPolicy, type CheckLedger, type CognitionCheckV1, type EligibleRevision, type Impact } from "../../sdk/services/cognition-check.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import { COGNITION_SOURCE, parseActors, fragment, type Actor, type Entry } from "./index.ts";
import { COGNITION_CHECK_V2, COGNITION_REVIEW_V2, IDENTITY_AUDIT_V1, IDENTITY_COMMIT, parseIdentityAssessment, parseIdentityProposal, parseIdentityAudit, identityApproved, type CognitionCheckV2, type IdentityPolicy, type IdentityTarget, type IdentityEligible, type IdentityAudit, type L2Change } from "../../sdk/services/identity-check.ts";
import { COGNITION_MATH_V1, type CognitionMathV1 } from "../../sdk/services/cognition-math.ts";
import { COGNITION_CHECK_V3, COGNITION_REVIEW_V3, IDENTITY_AUDIT_V2, IDENTITY_BATCH_COMMIT, parseIdentityBatch, parseJointAudit, jointApproved, type JointAudit } from "../../sdk/services/identity-batch.ts";
import { COGNITION_RETRIEVAL_V1, type CognitionRetrievalV1, type CognitionDocument } from "../../sdk/services/cognition-retrieval.ts";
import {EVIDENCE_V2,type EventEvidenceV2} from "../../sdk/services/evidence-events.ts";
import {COGNITION_CHECK_V4,COGNITION_REVIEW_V4,IDENTITY_AUDIT_V3,EVIDENCE_QUOTES_V1,type EvidenceQuotesV1,type EventCognitionCheck,type EventReviewEvidence} from "../../sdk/services/event-consumers.ts";

import {
  ACTIVATION_MATERIALS_V1, CIF_ACTIVATION_V1, CIF_INITIALIZE,
  type ActivationMaterialsV1, type CifActivationV1,
} from "../../sdk/services/character-activation.ts";
import { activationBrief, initializedActor } from "./activation.ts";
import { actorView, parseCif04 } from "./profile04.ts";

type AuditedImpact = Impact & { sequence: number; version: number; weight: number; effective: number; day: number };
type Tracking = CheckLedger & { targetId: string; impacts: AuditedImpact[]; revisions: { version: number; text: string; check: number; day: number; ledger: CheckLedger; audit?: IdentityAudit | JointAudit }[]; identityAudits?: { day: number; audit: IdentityAudit | JointAudit }[] };
type EvolvingActor = Actor & { nextDay: number; tracking: Tracking[]; activatedAt?: string; social?: SocialChange[] };
type State = { schemaVersion: 2 | 3 | 4 | 5 | 6; actors: EvolvingActor[] };
type ReviewEvidence=EvidenceRecord|EventReviewEvidence;
type AnyEligible=Omit<EligibleRevision,"evidence">&{evidence:ReviewEvidence[]};
type AnyIdentityEligible=Omit<IdentityEligible,"evidence">&{evidence:ReviewEvidence[]};
const invalid = (): never => { throw Error("cognition_check_invalid"); };
const state = (v: Json, schemaVersion: number): State => { const s = object(v); if (s.schemaVersion !== schemaVersion || !Array.isArray(s.actors)) return invalid(); return s as unknown as State; };
const actor = (s: State, id: string) => s.actors.find(a => a.actorId === id) ?? invalid();
const validId = (v: unknown) => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(v);
const bounded = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
export const saturated = (weight: number, capacity: number) => -capacity * Math.expm1(-weight / capacity);
const newTracking = (targetId: string): Tracking => ({ targetId, groups: {}, support: 0, opposition: 0, impacts: [], revisions: [] });
const asJson = (v: unknown) => v as Json;

/** Alternative version of the same cognition owner, never a second truth store. */
function buildEvolvingCif(identityEnabled: boolean, batchEnabled = false, boundedProjection = false,events=false, activationEnabled = false, perceived = false): PluginModule { return {
  id: "character-cif", version: activationEnabled ? "7.0.0" : events?"6.0.0":boundedProjection ? "5.0.0" : batchEnabled ? "4.0.0" : identityEnabled ? "3.0.0" : "2.0.0", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, events?EVIDENCE_V2:EVIDENCE_V1, DAY_CLOCK_V1, ...(events?[EVIDENCE_QUOTES_V1,COGNITION_MATH_V1,COGNITION_REVIEW_V4,IDENTITY_AUDIT_V3]:batchEnabled ? [COGNITION_MATH_V1, COGNITION_REVIEW_V3, IDENTITY_AUDIT_V2] : identityEnabled ? [COGNITION_REVIEW_V2, IDENTITY_AUDIT_V1] : []), ...(boundedProjection ? [COGNITION_RETRIEVAL_V1] : []), ...(activationEnabled ? [ACTIVATION_MATERIALS_V1] : [])], provides: [COGNITION_SOURCE, ...(perceived ? [PERCEPTION_V1] : []), ...(activationEnabled ? [CIF_ACTIVATION_V1] : []), events?COGNITION_CHECK_V4:batchEnabled ? COGNITION_CHECK_V3 : identityEnabled ? COGNITION_CHECK_V2 : COGNITION_CHECK_V1],
  apply(ctx, config) {
    const c = object(config), initial = parseActors(c.actors);
    if (c.cif04 !== undefined && !boundedProjection) throw Error("cif04_requires_bounded_cif");
    const profiles = c.cif04 === undefined ? undefined : parseCif04(c.cif04, initial);
    const deferred = new Map<string, Actor>();
    if (activationEnabled) {
      const ids = c.deferredActors;
      if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) return invalid();
      for (const id of ids) {
        const base = initial.find(a => a.actorId === id);
        if (!base) return invalid();
        deferred.set(base.actorId, base);
      }
    }
    const retrieval = boundedProjection ? ctx.get(COGNITION_RETRIEVAL_V1) as CognitionRetrievalV1 : undefined;
    const schemaVersion = activationEnabled ? 6 : events?5:batchEnabled ? 4 : identityEnabled ? 3 : 2, readState = (v: Json) => state(v, schemaVersion);
    const limit = batchEnabled ? c.maxIdentityRevisions ?? 3 : 1;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 3) throw Error("identity_batch_limit_invalid");
    const math = batchEnabled ? ctx.get(COGNITION_MATH_V1) as CognitionMathV1 : { weight: (m: number, q: number, n: number) => 100 * m * q * n, saturated, net: (s: number, o: number) => o - s };
    const sat = (w: number, c: number) => { const v = math.saturated(w, c); if (!bounded(v, 0, c)) throw Error("cognition_math_invalid"); return v; };
    const net = (s: number, o: number) => { const n = math.net(s, o); if (!bounded(n, -s, o)) throw Error("cognition_math_invalid"); return n; };
    if (!Array.isArray(c.policies) || c.policies.length > 8192) invalid();
    const policies = new Map<string, CheckPolicy>();
    const identityPolicies = new Map<string, IdentityPolicy>();
    const key = (a: string, t: string) => JSON.stringify([a, t]);
    const extra = identityEnabled ? c.identityPolicies : [];
    if (!Array.isArray(extra) || extra.length > 8192) invalid();
    for (const raw of [...(c.policies as Json[]), ...(extra as Json[])] as unknown as CheckPolicy[]) {
      if (!raw || typeof raw.actorId !== "string" || !validId(raw.targetId) || !bounded(raw.threshold, 1, 300) || !Array.isArray(raw.groups) || !raw.groups.length || raw.groups.length > 32) invalid();
      const target = initial.find(a => a.actorId === raw.actorId)?.entries.find(e => e.id === raw.targetId) ?? invalid();
      if (policies.has(key(raw.actorId, raw.targetId))) invalid();
      const seen = new Set<string>();
      for (const g of raw.groups) {
        if (!g || !validId(g.id) || typeof g.description !== "string" || !g.description.trim() || g.description.length > 500 || !bounded(g.capacity, 1, 150) || seen.has(g.id)) invalid();
        seen.add(g.id);
      }
      // The ceiling is asymptotic: equality is not attainable at finite evidence weight.
      if (raw.threshold >= raw.groups.reduce((sum, g) => sum + g.capacity, 0)) throw Error("cognition_threshold_unreachable");
      if (target.kind === "identity") {
        if (!identityEnabled || !(extra as unknown as IdentityPolicy[]).includes(raw as IdentityPolicy)) invalid();
        const p = raw as IdentityPolicy;
        const floor: Record<string, number> = { expression: 100, commitment: 140, dream: 140, "possible-self": 140, "self-model": 180, needs: 200, values: 240, "core-schema": 240, appraisal: 180 };
        const core = target.section === "values" || target.section === "core-schema" || target.section === "needs";
        const deep = core || target.section === "self-model" || target.section === "appraisal";
        if (p.threshold < (floor[target.section] ?? 240) || p.groups.some(g => g.capacity >= p.threshold) ||
          !Array.isArray(p.anchors) || !p.anchors.length || p.anchors.length > 8 || p.anchors.some(s => typeof s !== "string" || s.length < 2 || s.length > 500 || !target.text.includes(s)) ||
          !Number.isSafeInteger(p.minGroups) || p.minGroups < (core ? 5 : deep ? 4 : 3) || p.minGroups > p.groups.length ||
          !Number.isSafeInteger(p.minDays) || p.minDays < (core ? 6 : deep ? 4 : 3) || p.minDays > 365 ||
          !Number.isSafeInteger(p.minSpanDays) || p.minSpanDays < Math.max(p.minDays - 1, core ? 14 : deep ? 7 : 4) || p.minSpanDays > 3650) throw Error("identity_policy_invalid");
        if (p.groups.filter(g => g.capacity > 15).length < p.minGroups || p.groups.reduce((sum, g) => sum + g.capacity, 0) <= 5 * p.minDays) throw Error("cognition_threshold_unreachable");
        identityPolicies.set(key(raw.actorId, raw.targetId), structuredClone(p));
      } else if ((extra as unknown as CheckPolicy[]).includes(raw)) invalid();
      policies.set(key(raw.actorId, raw.targetId), structuredClone(raw));
    }
    const evidence = ctx.get(events?EVIDENCE_V2:EVIDENCE_V1) as EvidenceV1|EventEvidenceV2, clock = ctx.get(DAY_CLOCK_V1) as DayClockV1;
    const quotes=events?ctx.get(EVIDENCE_QUOTES_V1) as EvidenceQuotesV1:undefined;
    function readOwned(id:string):ReviewEvidence[]{
      const observer = perception?.view(id);
      return evidence.read(id).flatMap((e):ReviewEvidence[]=>{
      if("audience" in e){if(!e.audience.includes(id)||!quotes)throw Error("cognition_evidence_invalid");const statements=quotes.playerStatements(e,id);if(!Array.isArray(statements)||statements.length>256||statements.some(s=>typeof s!=="string"||!s.trim()||s.length>4000))throw Error("cognition_evidence_invalid");return [{...(observer ? observer.evidence(e) : e),literalPlayerStatements:[...statements]}];}
      return e.recipientId===id?[e]:[];
    });}
    const targets = (a: EvolvingActor): CheckTarget[] => a.tracking.filter(t => !identityPolicies.has(key(a.actorId, t.targetId))).map(t => {
      const e = a.entries.find(e => e.id === t.targetId)!;
      if (e.kind === "identity") return invalid();
      return { id: e.id, kind: e.kind, text: e.text, version: e.version, policy: structuredClone(policies.get(key(a.actorId, e.id))!), ledger: { groups: structuredClone(t.groups), support: t.support, opposition: t.opposition } };
    });
    const identityTargets = (a: EvolvingActor): IdentityTarget[] => a.tracking.filter(t => identityPolicies.has(key(a.actorId, t.targetId))).map(t => {
      const e = a.entries.find(e => e.id === t.targetId)!; if (e.kind !== "identity") return invalid();
      return { id: e.id, kind: "identity", section: e.section, text: e.text, version: e.version, policy: structuredClone(identityPolicies.get(key(a.actorId, e.id))!), ledger: { groups: structuredClone(t.groups), support: t.support, opposition: t.opposition } };
    });
    const l2Changes = (a: EvolvingActor, day: number): L2Change[] => a.tracking.filter(t => !identityPolicies.has(key(a.actorId, t.targetId))).flatMap(t => t.revisions.map((r, i) => ({
      targetId: t.targetId, version: r.version + 1, day: r.day, before: r.text, after: t.revisions[i + 1]?.text ?? a.entries.find(e => e.id === t.targetId)!.text,
      evidenceIds: [...new Set(t.impacts.filter(x => x.version === r.version && x.effective > 0).map(x => x.evidenceId))],
    }))).filter(r => r.day < day).sort((a, b) => b.day - a.day || a.targetId.localeCompare(b.targetId, "en")).slice(0, 16);
    const track = (a: Actor): EvolvingActor => ({
      ...a, nextDay: 1, tracking: a.entries.filter(e => policies.has(key(a.actorId, e.id))).map(e => newTracking(e.id)),
    });
    const domain = domainRegistry(ctx).register({
      namespace: "cognition",
      initial: asJson({ schemaVersion, actors: initial.filter(a => !deferred.has(a.actorId)).map(track) }),
      commands: perceived ? {
        // The trusted GM decides recognition. Only check the observer, provenance and order here.
        [RECORD_RECOGNITION](s: Json, p: Json) {
          const { observerId, targetId, recognized, evidenceId } = object(p);
          if (Object.keys(object(p)).length !== 4 || typeof observerId !== "string" || typeof targetId !== "string" ||
              targetId === observerId || typeof recognized !== "boolean" || typeof evidenceId !== "string") return invalid();
          const a = actor(readState(s), observerId);
          const source = (evidence as EventEvidenceV2).read(observerId).find(e => e.id === evidenceId);
          const prior = a.social?.find(row => row.targetId === targetId);
          if (!source?.audience.includes(targetId) || !source.audience.includes(observerId) ||
              (prior && Number(prior.evidenceId) >= source.sourceSequence)) throw Error("social_evidence_invalid");
          return [{ type: "cognition.recognized", payload: p }];
        },
      } : {}, reducers: {
      ...(perceived ? {
        "cognition.recognized": (s: Json, p: Json) => {
          const prev = readState(s), { observerId, ...change } = p as RecognitionUpdate;
          return asJson({ ...prev, actors: prev.actors.map(a => a.actorId !== observerId ? a : {
            ...a, social: [...(a.social ?? []).filter(row => row.targetId !== change.targetId), change],
          }) });
        },
      } : {}),
      ...(activationEnabled ? {
        "cognition.initialized": (s: Json, p: Json) => {
          const previous = readState(s), next = object(p).actor as unknown as EvolvingActor;
          if (previous.actors.some(a => a.actorId === next.actorId)) throw Error("cif_already_initialized");
          return asJson({ ...previous, actors: [...previous.actors, next] });
        },
      } : {}),
      "cognition.reviewed": (s, p) => {
        const prev = readState(s), next = object(p).actor as unknown as EvolvingActor, a = actor(prev, next.actorId);
        if (next.nextDay !== a.nextDay + 1) throw Error("cognition_day_stale");
        return asJson({ schemaVersion, actors: prev.actors.map(x => x.actorId === next.actorId ? next : x) });
      },
    } });
    ctx.effect(() => domain.dispose);
    const perception = perceived ? socialView(initial, profiles ?? invalid(), id =>
      readState(domain.read()).actors.find(a => a.actorId === id)?.social ?? []) : undefined;
    if (perception) ctx.provide(PERCEPTION_V1, perception);
    if (activationEnabled) {
      const materials = ctx.get(ACTIVATION_MATERIALS_V1) as ActivationMaterialsV1;
      const briefFor = (s: State, actorId: string) => {
        const base = deferred.get(actorId);
        if (!base) throw Error("cif_actor_unmanaged");
        if (s.actors.some(a => a.actorId === actorId)) throw Error("cif_already_initialized");
        return { base, brief: activationBrief(base, materials) };
      };
      const release = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(CIF_INITIALIZE, (s, input, draft) => {
        const request = object(input);
        if (Object.keys(request).length !== 1 || typeof request.actorId !== "string") return invalid();
        const { base, brief } = briefFor(readState(s), request.actorId);
        const next = { ...track(initializedActor(base, brief, draft)), activatedAt: brief.at };
        return [{ type: "cognition.initialized", payload: asJson({ actor: next }) }];
      });
      ctx.effect(() => release);
      ctx.provide(CIF_ACTIVATION_V1, {
        status(id) {
          if (!deferred.has(id)) return "unmanaged";
          return readState(domain.read()).actors.some(a => a.actorId === id) ? "ready" : "pending";
        },
        brief(id) { return briefFor(readState(domain.read()), id).brief; },
      } satisfies CifActivationV1);
    }
    const dayEvidence = (a: EvolvingActor, r: CheckRequest): ReviewEvidence[] => {
      if (r.actorId !== a.actorId || r.day !== a.nextDay || r.day >= clock.day() || !Array.isArray(r.evidenceIds) || r.evidenceIds.length > 4096 || new Set(r.evidenceIds).size !== r.evidenceIds.length) throw Error("cognition_day_stale");
      const available = new Map(readOwned(a.actorId).filter(e=>!("audience" in e)||e.time?.day===r.day).map(e => [e.id, e]));
      return r.evidenceIds.map(id => available.get(id) ?? invalid());
    };
    function evaluate(original: EvolvingActor, request: CheckRequest, assessment: Assessment, identityImpacts: Impact[] = []) {
      const a = structuredClone(original), refs = new Map(dayEvidence(a, request).map(e => [e.id, e])), touched = new Set<string>();
      if (assessment.impacts.some(i => identityPolicies.has(key(a.actorId, i.targetId))) || identityImpacts.some(i => !identityPolicies.has(key(a.actorId, i.targetId)))) throw Error("identity_target_forbidden");
      const ordered = [...assessment.impacts, ...identityImpacts].sort((x, y) => (refs.get(x.evidenceId)?.sourceSequence ?? 0) - (refs.get(y.evidenceId)?.sourceSequence ?? 0) || x.targetId.localeCompare(y.targetId, "en"));
      const batch = new Set<string>();
      for (const impact of ordered) {
        const t = a.tracking.find(t => t.targetId === impact.targetId), policy = policies.get(key(a.actorId, impact.targetId)), source = refs.get(impact.evidenceId);
        const group = policy?.groups.find(g => g.id === impact.groupId);
        if (!t || !group || !source) throw Error("cognition_evidence_invalid");
        // Multiple L1 entries or two utterances from one world fact are not independent evidence.
        const unit = JSON.stringify([impact.targetId, source.sourceSequence]);
        if (batch.has(unit)) throw Error("cognition_evidence_invalid");
        batch.add(unit);
        if (t.impacts.some(i => i.sequence === source.sourceSequence)) continue;
        const weight = math.weight(impact.diagnosticity, impact.credibility, impact.novelty);
        if (!bounded(weight, 0, 100)) throw Error("cognition_math_invalid");
        const counts = Object.hasOwn(t.groups, group.id) ? t.groups[group.id] : { support: 0, oppose: 0 };
        const before = counts[impact.direction];
        const effective = sat(before + weight, group.capacity) - sat(before, group.capacity);
        if (!bounded(effective, 0, group.capacity)) throw Error("cognition_math_invalid");
        // Opposing evidence must remain effective even if the same group has accumulated support.
        Object.defineProperty(t.groups, group.id, { value: { ...counts, [impact.direction]: before + weight }, enumerable: true, writable: true, configurable: true });
        t[impact.direction === "support" ? "support" : "opposition"] += effective;
        const version = a.entries.find(e => e.id === t.targetId)!.version;
        t.impacts.push({ ...impact, sequence: source.sourceSequence, version, weight, effective, day: request.day });
        if (impact.direction === "oppose" && effective > 0) touched.add(t.targetId);
      }
      for (const claim of assessment.knowledge) {
        const source = refs.get(claim.evidenceId);
        if (!source || ("literalPlayerStatements" in source?!source.literalPlayerStatements.some(s=>s.includes(claim.quote)):!source.text.includes(claim.quote)||source.speaker.kind !== "player")) throw Error("cognition_evidence_invalid");
        const id = "reported-" + source.sourceSequence;
        const text = "玩家曾说：“" + claim.quote + "”（尚未独立证实）";
        if (a.entries.some(e => e.id === id || (e.kind === "epistemic" && e.text.normalize("NFKC") === text.normalize("NFKC")))) continue;
        // Full diary/evidence remains durable; optional new claim indexes must not prevent
        // the actor's existing cognition from evolving when the authored/context limit is full.
        if (a.entries.length >= 256) continue;
        a.entries.push({ id, version: 1, kind: "epistemic", text, status: "uncertain", confidence: 0.5, opposingSourceIds: [], sourceIds: [source.id] });
      }
      const eligible: AnyEligible[] = [];
      for (const target of targets(a)) {
        const check = net(target.ledger.support, target.ledger.opposition);
        if (!touched.has(target.id) || check + 1e-9 < target.policy.threshold) continue;
        const ledger = a.tracking.find(t => t.targetId === target.id)!;
        const recent = ledger.impacts.filter(i => i.version === target.version && i.effective > 0).sort((x, y) => y.effective - x.effective || x.sequence - y.sequence).slice(0, 32);
        const owned = new Map(readOwned(a.actorId).map(e => [e.id, e]));
        eligible.push({ target, check, evidence: recent.map(i => owned.get(i.evidenceId) ?? invalid()), reasons: recent.map(i => i.direction + ": " + i.reason) });
      }
      const identity: AnyIdentityEligible[] = [];
      for (const target of identityTargets(a)) {
        const t = a.tracking.find(t => t.targetId === target.id)!;
        const check = net(t.support, t.opposition);
        if (!touched.has(target.id) || check + 1e-9 < target.policy.threshold) continue;
        const epoch = t.impacts.filter(i => i.version === target.version && i.effective > 0);
        const winning = target.policy.groups.filter(g => net(sat(t.groups[g.id]?.support ?? 0, g.capacity), sat(t.groups[g.id]?.oppose ?? 0, g.capacity)) >= 15);
        const days = new Map<number, number>();
        for (const i of epoch) if (i.direction === "oppose" && winning.some(g => g.id === i.groupId)) days.set(i.day, (days.get(i.day) ?? 0) + i.effective);
        const significant = [...days].filter(([, value]) => value >= 5).map(([day]) => day).sort((x, y) => x - y);
        const spanDays = significant.length ? significant.at(-1)! - significant[0] : 0;
        if (winning.length < target.policy.minGroups || significant.length < target.policy.minDays || spanDays < target.policy.minSpanDays) continue;
        const owned = new Map(readOwned(a.actorId).map(e => [e.id, e]));
        // Select strongest source per winning group/day before filling the bounded audit input.
        const ranked = [...epoch].sort((x, y) => y.effective - x.effective || x.sequence - y.sequence);
        const selected = new Map<number, AuditedImpact>();
        for (const g of winning) { const i = ranked.find(i => i.groupId === g.id && i.direction === "oppose"); if (i) selected.set(i.sequence, i); }
        for (const d of significant) { if (selected.size >= 32) break; const i = ranked.find(i => i.day === d && i.direction === "oppose"); if (i) selected.set(i.sequence, i); }
        for (const i of ranked) { if (selected.size >= 32) break; selected.set(i.sequence, i); }
        const records = [...selected.values()];
        identity.push({ target, check, groups: winning.length, days: significant.length, spanDays, evidence: records.map(i => owned.get(i.evidenceId) ?? invalid()), reasons: records.map(i => i.direction + ": " + i.reason) });
      }
      identity.sort((x, y) => y.check / y.target.policy.threshold - x.check / x.target.policy.threshold || x.target.id.localeCompare(y.target.id, "en"));
      return { a, eligible, identity: identity.slice(0, limit as number) };
    }
    const service = {
      actors: () => readState(domain.read()).actors.map(a => a.actorId),
      nextDay: (id:string) => actor(readState(domain.read()), id).nextDay,
      read: (id:string) => targets(actor(readState(domain.read()), id)),
      brief(r:CheckRequest) { const a = actor(readState(domain.read()), r.actorId); return { actorId: a.actorId, day: r.day, identity: a.entries.filter(e => e.kind === "identity").map(e => e.text), targets: targets(a), evidence: dayEvidence(a, r) }; },
      preview(r:CheckRequest, assessment:Assessment) { return evaluate(actor(readState(domain.read()), r.actorId), r, parseAssessment(assessment)).eligible; },
    };
    const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(batchEnabled ? IDENTITY_BATCH_COMMIT : identityEnabled ? IDENTITY_COMMIT : COGNITION_COMMIT, (s, request, candidate) => {
      const r = object(request) as unknown as CheckRequest, p = object(candidate);
      const assessment = identityEnabled ? parseIdentityAssessment(p.assessment) : { l2: parseAssessment(p.assessment), identityImpacts: [] };
      const { a, eligible, identity } = evaluate(actor(readState(s), r.actorId), r, assessment.l2, assessment.identityImpacts);
      const revisions = parseRevisions(p.revisions);
      if (new Set(revisions.map(r => r.targetId)).size !== revisions.length || revisions.length !== eligible.length || revisions.some(r => !eligible.some(e => e.target.id === r.targetId))) throw Error("cognition_revision_forbidden");
      function applyRevision(rev: { targetId: string; text: string | null }, audit?: IdentityAudit | JointAudit) {
        if (rev.text === null) return; // explicit reviewer abstention, retain pressure
        const entry = a.entries.find(e => e.id === rev.targetId)!;
        if ((entry.kind === "identity" && !audit) || entry.text.trim() === rev.text.trim()) throw Error("cognition_revision_forbidden");
        const t = a.tracking.find(t => t.targetId === entry.id)!;
        t.revisions.push({ version: entry.version, text: entry.text, check: net(t.support, t.opposition), day: r.day, ledger: { groups: structuredClone(t.groups), support: t.support, opposition: t.opposition }, ...(audit ? { audit } : {}) });
        const related = t.impacts.filter(i => i.version === entry.version && i.effective > 0);
        entry.sourceIds = [...new Set(related.map(i => i.evidenceId))];
        if (entry.kind === "epistemic") { entry.status = "uncertain"; entry.confidence = 0.5; entry.opposingSourceIds = []; }
        entry.text = rev.text; entry.version++;
        // New proposition/version has its own evidence budget; old source sequences stay in
        // the immutable audit ledger and can never be counted again for this target.
        t.support = 0; t.opposition = 0; t.groups = {};
      }
      for (const rev of revisions) applyRevision(rev);
      if (batchEnabled) {
        const proposals = parseIdentityBatch(p.identity);
        if (proposals.length !== identity.length || proposals.some(q => !identity.some(e => e.target.id === q.targetId))) throw Error("identity_revision_forbidden");
        const changes = proposals.filter(q => q.text !== null);
        if (!changes.length) { if (p.audit !== null) throw Error("identity_revision_forbidden"); }
        else {
          const audit = parseJointAudit(p.audit);
          if (audit.items.length !== changes.length || changes.some(q => {
            const target = identity.find(e => e.target.id === q.targetId)!.target;
            return q.text === target.text || !target.policy.anchors.every(a => q.text!.includes(a)) || !audit.items.some(i => i.targetId === q.targetId && i.version === target.version && i.text === q.text);
          })) throw Error("identity_revision_forbidden");
          // One veto applies to every proposed identity change; no partial personality update.
          for (const q of changes) {
            const t = a.tracking.find(x => x.targetId === q.targetId)!;
            (t.identityAudits ??= []).push({ day: r.day, audit });
          }
          if (jointApproved(audit)) for (const q of changes) applyRevision(q, audit);
        }
      } else if (identityEnabled) {
        if (!identity.length) { if (p.identity !== null || p.audit !== null) throw Error("identity_revision_forbidden"); }
        else {
          const proposal = parseIdentityProposal(p.identity), target = identity[0].target;
          if (proposal.targetId !== target.id) throw Error("identity_revision_forbidden");
          if (proposal.text === null) { if (p.audit !== null) throw Error("identity_revision_forbidden"); }
          else {
            const audit = parseIdentityAudit(p.audit);
            if (audit.targetId !== target.id || audit.version !== target.version || audit.text !== proposal.text || proposal.text === target.text || !target.policy.anchors.every(s => proposal.text!.includes(s))) throw Error("identity_revision_forbidden");
            const t = a.tracking.find(x => x.targetId === target.id)!;
            (t.identityAudits ??= []).push({ day: r.day, audit });
            if (identityApproved(audit)) applyRevision(proposal, audit);
          }
        }
      }
      a.nextDay++;
      return [{ type: "cognition.reviewed", payload: asJson({ actor: a }) }];
    });
    ctx.effect(() => dispose);
    if (identityEnabled) ctx.provide(events?COGNITION_CHECK_V4:batchEnabled ? COGNITION_CHECK_V3 : COGNITION_CHECK_V2, { ...service,
      identity: (id:string) => identityTargets(actor(readState(domain.read()), id)),
      brief(r:CheckRequest) { const a = actor(readState(domain.read()), r.actorId); return { ...service.brief(r), identityTargets: identityTargets(a), l2Changes: l2Changes(a, r.day) }; },
      preview(r:CheckRequest, assessment:unknown) { const p = parseIdentityAssessment(assessment), result = evaluate(actor(readState(domain.read()), r.actorId), r, p.l2, p.identityImpacts); return { l2: result.eligible, identity: result.identity }; },
    } as CognitionCheckV2|EventCognitionCheck);
    else ctx.provide(COGNITION_CHECK_V1, service as CognitionCheckV1);
    ctx.provide(COGNITION_SOURCE, { read(q) {
      if (q.scope !== "actor" || !q.visibleCharacterIds.includes(q.actorId)) throw Error("cif_actor_unavailable");
      const snapshot = readState(domain.read());
      if (deferred.has(q.actorId) && !snapshot.actors.some(a => a.actorId === q.actorId)) return [];
      const a = actor(snapshot, q.actorId);
      if (!retrieval) return a.entries.map(e => fragment(a.actorId, e));
      const identity = a.entries.filter(e => e.kind === "identity");
      const profile = profiles?.get(a.actorId);
      const observer = perception?.view(q.actorId);
      const query = observer ? { ...q, visibleCharacterIds: q.visibleCharacterIds.map(observer.label) } : q;
      const view = profile && actorView(profile, query, observer);
      const documents: CognitionDocument[] = [];
      const optional = new Map<string, Entry>();
      for (const e of a.entries) {
        if (e.kind === "identity" || (view && !view.include(e))) continue;
        if (!view && observer && e.kind === "social" && e.targetId !== "player" &&
            !observer.recognizes(e.targetId) && !q.playerText.includes(e.targetId)) continue;
        optional.set(e.id, e);
        documents.push({ id: e.id, kind: e.kind, text: e.text, ...(e.kind === "social" ? { targetId: e.targetId } : {}) });
      }
      const limit = Math.min(32, 128 - identity.length);
      const hits = retrieval.rank(structuredClone(query), structuredClone(documents), limit);
      if (!Array.isArray(hits) || hits.length > limit || new Set(hits.map(h => h?.id)).size !== hits.length || hits.some(h => !h || !optional.has(h.id) || !bounded(h.score, 0, 1))) throw Error("cognition_retrieval_invalid");
      const selected = hits.map(h => {
        const e = optional.get(h.id)!;
        const row = fragment(a.actorId, e);
        return { ...row, text: (view?.label(e) ?? "") + row.text, priority: Math.round(50 + 49 * h.score) };
      });
      return [...identity.map(e => fragment(a.actorId, e)), ...selected, ...(view?.references ?? [])];
    } } satisfies ContextSourceV1);
  },
}; }
export const evolvingCif = buildEvolvingCif(false);
export const identityCif = buildEvolvingCif(true);
export const batchIdentityCif = buildEvolvingCif(true, true);
export const boundedIdentityCif = buildEvolvingCif(true, true, true);
export const eventIdentityCif = buildEvolvingCif(true,true,true,true);
export const activationEventCif = buildEvolvingCif(true, true, true, true, true);
export const perceivedEventCif = buildEvolvingCif(true, true, true, true, true, true);
