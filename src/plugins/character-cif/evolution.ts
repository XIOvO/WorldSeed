import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import {
  ACTIVATION_MATERIALS_V1,
  CIF_ACTIVATION_V1,
  CIF_INITIALIZE,
  type ActivationMaterialsV1,
  type CifActivationV1,
} from "../../sdk/services/character-activation.ts";
import {
  COGNITION_CHECK_V1,
  COGNITION_COMMIT,
  parseAssessment,
  type Assessment,
  type CheckRequest,
  type CognitionCheckV1,
} from "../../sdk/services/cognition-check.ts";
import { COGNITION_MATH_V1, type CognitionMathV1 } from "../../sdk/services/cognition-math.ts";
import { COGNITION_RETRIEVAL_V1, type CognitionRetrievalV1 } from "../../sdk/services/cognition-retrieval.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../../sdk/services/day-clock.ts";
import {
  COGNITION_CHECK_V4,
  COGNITION_REVIEW_V4,
  EVIDENCE_QUOTES_V1,
  IDENTITY_AUDIT_V3,
  type EventCognitionCheck,
  type EvidenceQuotesV1,
} from "../../sdk/services/event-consumers.ts";
import { EVIDENCE_V1, type EvidenceV1 } from "../../sdk/services/evidence.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../../sdk/services/evidence-events.ts";
import {
  COGNITION_CHECK_V3,
  COGNITION_REVIEW_V3,
  IDENTITY_AUDIT_V2,
  IDENTITY_BATCH_COMMIT,
} from "../../sdk/services/identity-batch.ts";
import {
  COGNITION_CHECK_V2,
  COGNITION_REVIEW_V2,
  IDENTITY_AUDIT_V1,
  IDENTITY_COMMIT,
  parseIdentityAssessment,
  type CognitionCheckV2,
} from "../../sdk/services/identity-check.ts";
import { PERCEPTION_V1, RECORD_RECOGNITION, type RecognitionUpdate } from "../../sdk/services/perception.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { activationBrief, initializedActor } from "./activation.ts";
import { commitCognitionReview, createCognitionSource } from "./evolution-commit.ts";
import { evaluateCognition, type EvaluateContext } from "./evolution-evaluate.ts";
import { parseEvolutionPolicies, readIdentityTargets, readL2Changes, readTargets } from "./evolution-policy.ts";
import {
  asJson,
  bounded,
  findActor,
  invalid,
  newTracking,
  policyKey,
  readState,
  saturated,
  type CifVariant,
  type EvolvingActor,
  type MathOps,
  type ReviewEvidence,
  type State,
} from "./evolution-types.ts";
import { COGNITION_SOURCE, parseActors, type Actor } from "./index.ts";
import { parseCif04 } from "./profile04.ts";
import { socialView } from "./social.ts";

export { saturated };

// A plugin revision can change projection or perception without changing persisted state.
const basic: CifVariant = { version: "2.0.0", schemaVersion: 2 };
const identity: CifVariant = { ...basic, version: "3.0.0", schemaVersion: 3, identityEnabled: true };
const batch: CifVariant = { ...identity, version: "4.0.0", schemaVersion: 4, batchEnabled: true };
const boundedView: CifVariant = { ...batch, version: "5.0.0", boundedProjection: true };
const eventView: CifVariant = { ...boundedView, version: "6.0.0", schemaVersion: 5, events: true };
const activated: CifVariant = { ...eventView, version: "7.0.0", schemaVersion: 6, activationEnabled: true };
const perception: CifVariant = { ...activated, perceived: true };

/** Alternative version of the same cognition owner, never a second truth store. */
function buildEvolvingCif(variant: CifVariant): PluginModule {
  const {
    version,
    schemaVersion,
    identityEnabled = false,
    batchEnabled = false,
    boundedProjection = false,
    events = false,
    activationEnabled = false,
    perceived = false,
  } = variant;

  return {
    id: "character-cif",
    version,
    inject: [
      DOMAIN_REGISTRY,
      PREPARED_REGISTRY,
      events ? EVIDENCE_V2 : EVIDENCE_V1,
      DAY_CLOCK_V1,
      ...(events
        ? [EVIDENCE_QUOTES_V1, COGNITION_MATH_V1, COGNITION_REVIEW_V4, IDENTITY_AUDIT_V3]
        : batchEnabled
          ? [COGNITION_MATH_V1, COGNITION_REVIEW_V3, IDENTITY_AUDIT_V2]
          : identityEnabled
            ? [COGNITION_REVIEW_V2, IDENTITY_AUDIT_V1]
            : []),
      ...(boundedProjection ? [COGNITION_RETRIEVAL_V1] : []),
      ...(activationEnabled ? [ACTIVATION_MATERIALS_V1] : []),
    ],
    provides: [
      COGNITION_SOURCE,
      ...(perceived ? [PERCEPTION_V1] : []),
      ...(activationEnabled ? [CIF_ACTIVATION_V1] : []),
      events
        ? COGNITION_CHECK_V4
        : batchEnabled
          ? COGNITION_CHECK_V3
          : identityEnabled
            ? COGNITION_CHECK_V2
            : COGNITION_CHECK_V1,
    ],
    apply(ctx, config) {
      const c = object(config);
      const initial = parseActors(c.actors);
      if (c.cif04 !== undefined && !boundedProjection) throw Error("cif04_requires_bounded_cif");
      const profiles = c.cif04 === undefined ? undefined : parseCif04(c.cif04, initial);

      const deferred = new Map<string, Actor>();
      if (activationEnabled) {
        const ids = c.deferredActors;
        if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) return invalid();
        for (const id of ids) {
          const base = initial.find((a) => a.actorId === id) ?? invalid();
          deferred.set(base.actorId, base);
        }
      }

      const retrieval = boundedProjection ? (ctx.get(COGNITION_RETRIEVAL_V1) as CognitionRetrievalV1) : undefined;
      const limit = batchEnabled ? (c.maxIdentityRevisions ?? 3) : 1;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 3) {
        throw Error("identity_batch_limit_invalid");
      }

      const rawMath = batchEnabled
        ? (ctx.get(COGNITION_MATH_V1) as CognitionMathV1)
        : {
            weight: (m: number, q: number, n: number) => 100 * m * q * n,
            saturated,
            net: (s: number, o: number) => o - s,
          };
      const math: MathOps = {
        weight: rawMath.weight,
        sat(w, cap) {
          const v = rawMath.saturated(w, cap);
          if (!bounded(v, 0, cap)) throw Error("cognition_math_invalid");
          return v;
        },
        net(s, o) {
          const n = rawMath.net(s, o);
          if (!bounded(n, -s, o)) throw Error("cognition_math_invalid");
          return n;
        },
      };

      const parsed = parseEvolutionPolicies(initial, c.policies, c.identityPolicies, identityEnabled);
      const evidence = ctx.get(events ? EVIDENCE_V2 : EVIDENCE_V1) as EvidenceV1 | EventEvidenceV2;
      const clock = ctx.get(DAY_CLOCK_V1) as DayClockV1;
      const quotes = events ? (ctx.get(EVIDENCE_QUOTES_V1) as EvidenceQuotesV1) : undefined;

      const track = (a: Actor): EvolvingActor => ({
        ...a,
        nextDay: 1,
        tracking: a.entries
          .filter((e) => parsed.policies.has(policyKey(a.actorId, e.id)))
          .map((e) => newTracking(e.id)),
      });

      const domain = domainRegistry(ctx).register({
        namespace: "cognition",
        initial: asJson({
          schemaVersion,
          actors: initial.filter((a) => !deferred.has(a.actorId)).map(track),
        }),
        commands: perceived
          ? {
              // The trusted GM decides recognition. Only check the observer, provenance and order here.
              [RECORD_RECOGNITION](s: Json, p: Json) {
                const { observerId, targetId, recognized, evidenceId } = object(p);
                if (
                  Object.keys(object(p)).length !== 4 ||
                  typeof observerId !== "string" ||
                  typeof targetId !== "string" ||
                  targetId === observerId ||
                  typeof recognized !== "boolean" ||
                  typeof evidenceId !== "string"
                ) {
                  return invalid();
                }
                const a = findActor(readState(s, schemaVersion), observerId);
                const source = (evidence as EventEvidenceV2).read(observerId).find((e) => e.id === evidenceId);
                const prior = a.social?.find((row) => row.targetId === targetId);
                if (
                  !source?.audience.includes(targetId) ||
                  !source.audience.includes(observerId) ||
                  (prior && Number(prior.evidenceId) >= source.sourceSequence)
                ) {
                  throw Error("social_evidence_invalid");
                }
                return [{ type: "cognition.recognized", payload: p }];
              },
            }
          : {},
        reducers: {
          ...(perceived
            ? {
                "cognition.recognized": (s: Json, p: Json) => {
                  const prev = readState(s, schemaVersion);
                  const { observerId, ...change } = p as RecognitionUpdate;
                  return asJson({
                    ...prev,
                    actors: prev.actors.map((a) =>
                      a.actorId !== observerId
                        ? a
                        : { ...a, social: [...(a.social ?? []).filter((row) => row.targetId !== change.targetId), change] },
                    ),
                  });
                },
              }
            : {}),
          ...(activationEnabled
            ? {
                "cognition.initialized": (s: Json, p: Json) => {
                  const previous = readState(s, schemaVersion);
                  const next = object(p).actor as unknown as EvolvingActor;
                  if (previous.actors.some((a) => a.actorId === next.actorId)) {
                    throw Error("cif_already_initialized");
                  }
                  return asJson({ ...previous, actors: [...previous.actors, next] });
                },
              }
            : {}),
          "cognition.reviewed": (s, p) => {
            const prev = readState(s, schemaVersion);
            const next = object(p).actor as unknown as EvolvingActor;
            const a = findActor(prev, next.actorId);
            if (next.nextDay !== a.nextDay + 1) throw Error("cognition_day_stale");
            return asJson({
              schemaVersion,
              actors: prev.actors.map((x) => (x.actorId === next.actorId ? next : x)),
            });
          },
        },
      });
      ctx.effect(() => domain.dispose);

      const social = perceived
        ? socialView(
            initial,
            profiles ?? invalid(),
            (id) => readState(domain.read(), schemaVersion).actors.find((a) => a.actorId === id)?.social ?? [],
          )
        : undefined;
      if (social) ctx.provide(PERCEPTION_V1, social);

      if (activationEnabled) {
        const materials = ctx.get(ACTIVATION_MATERIALS_V1) as ActivationMaterialsV1;
        const briefFor = (s: State, actorId: string) => {
          const base = deferred.get(actorId);
          if (!base) throw Error("cif_actor_unmanaged");
          if (s.actors.some((a) => a.actorId === actorId)) throw Error("cif_already_initialized");
          return { base, brief: activationBrief(base, materials) };
        };
        const release = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(
          CIF_INITIALIZE,
          (s, input, draft) => {
            const request = object(input);
            if (Object.keys(request).length !== 1 || typeof request.actorId !== "string") return invalid();
            const { base, brief } = briefFor(readState(s, schemaVersion), request.actorId);
            const next = { ...track(initializedActor(base, brief, draft)), activatedAt: brief.at };
            return [{ type: "cognition.initialized", payload: asJson({ actor: next }) }];
          },
        );
        ctx.effect(() => release);
        ctx.provide(CIF_ACTIVATION_V1, {
          status(id) {
            if (!deferred.has(id)) return "unmanaged";
            return readState(domain.read(), schemaVersion).actors.some((a) => a.actorId === id) ? "ready" : "pending";
          },
          brief(id) {
            return briefFor(readState(domain.read(), schemaVersion), id).brief;
          },
        } satisfies CifActivationV1);
      }

      const readOwned = (id: string): ReviewEvidence[] => {
        const observer = social?.view(id);
        return evidence.read(id).flatMap((e): ReviewEvidence[] => {
          if ("audience" in e) {
            if (!e.audience.includes(id) || !quotes) throw Error("cognition_evidence_invalid");
            const statements = quotes.playerStatements(e, id);
            if (
              !Array.isArray(statements) ||
              statements.length > 256 ||
              statements.some((s) => typeof s !== "string" || !s.trim() || s.length > 4000)
            ) {
              throw Error("cognition_evidence_invalid");
            }
            return [{ ...(observer ? observer.evidence(e) : e), literalPlayerStatements: [...statements] }];
          }
          return e.recipientId === id ? [e] : [];
        });
      };

      const dayEvidence = (a: EvolvingActor, r: CheckRequest): ReviewEvidence[] => {
        if (
          r.actorId !== a.actorId ||
          r.day !== a.nextDay ||
          r.day >= clock.day() ||
          !Array.isArray(r.evidenceIds) ||
          r.evidenceIds.length > 4096 ||
          new Set(r.evidenceIds).size !== r.evidenceIds.length
        ) {
          throw Error("cognition_day_stale");
        }
        const available = new Map(
          readOwned(a.actorId)
            .filter((e) => !("audience" in e) || e.time?.day === r.day)
            .map((e) => [e.id, e]),
        );
        return r.evidenceIds.map((id) => available.get(id) ?? invalid());
      };

      const evalCtx: EvaluateContext = { parsed, math, limit, readOwned, dayEvidence };

      const service = {
        actors: () => readState(domain.read(), schemaVersion).actors.map((a) => a.actorId),
        nextDay: (id: string) => findActor(readState(domain.read(), schemaVersion), id).nextDay,
        read: (id: string) => readTargets(findActor(readState(domain.read(), schemaVersion), id), parsed),
        brief(r: CheckRequest) {
          const a = findActor(readState(domain.read(), schemaVersion), r.actorId);
          return {
            actorId: a.actorId,
            day: r.day,
            identity: a.entries.filter((e) => e.kind === "identity").map((e) => e.text),
            targets: readTargets(a, parsed),
            evidence: dayEvidence(a, r),
          };
        },
        preview(r: CheckRequest, assessment: Assessment) {
          return evaluateCognition(
            findActor(readState(domain.read(), schemaVersion), r.actorId),
            r,
            parseAssessment(assessment),
            [],
            evalCtx,
          ).eligible;
        },
      };

      const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(
        batchEnabled ? IDENTITY_BATCH_COMMIT : identityEnabled ? IDENTITY_COMMIT : COGNITION_COMMIT,
        (s, request, candidate) =>
          commitCognitionReview(s, request, candidate, { schemaVersion, identityEnabled, batchEnabled, evalCtx }),
      );
      ctx.effect(() => dispose);

      if (identityEnabled) {
        ctx.provide(events ? COGNITION_CHECK_V4 : batchEnabled ? COGNITION_CHECK_V3 : COGNITION_CHECK_V2, {
          ...service,
          identity: (id: string) => readIdentityTargets(findActor(readState(domain.read(), schemaVersion), id), parsed),
          brief(r: CheckRequest) {
            const a = findActor(readState(domain.read(), schemaVersion), r.actorId);
            return {
              ...service.brief(r),
              identityTargets: readIdentityTargets(a, parsed),
              l2Changes: readL2Changes(a, r.day, parsed),
            };
          },
          preview(r: CheckRequest, assessment: unknown) {
            const p = parseIdentityAssessment(assessment);
            const result = evaluateCognition(
              findActor(readState(domain.read(), schemaVersion), r.actorId),
              r,
              p.l2,
              p.identityImpacts,
              evalCtx,
            );
            return { l2: result.eligible, identity: result.identity };
          },
        } as CognitionCheckV2 | EventCognitionCheck);
      } else {
        ctx.provide(COGNITION_CHECK_V1, service as CognitionCheckV1);
      }

      ctx.provide(
        COGNITION_SOURCE,
        createCognitionSource({
          schemaVersion,
          readDomain: () => domain.read(),
          deferred,
          retrieval,
          profiles,
          perception: social,
        }),
      );
    },
  };
}

export const evolvingCif = buildEvolvingCif(basic);
export const identityCif = buildEvolvingCif(identity);
export const batchIdentityCif = buildEvolvingCif(batch);
export const boundedIdentityCif = buildEvolvingCif(boundedView);
export const eventIdentityCif = buildEvolvingCif(eventView);
export const activationEventCif = buildEvolvingCif(activated);
export const perceivedEventCif = buildEvolvingCif(perception);
