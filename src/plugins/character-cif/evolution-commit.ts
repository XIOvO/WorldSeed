import { object, type Json } from "../../sdk/index.ts";
import { parseAssessment, parseRevisions, type CheckRequest } from "../../sdk/services/cognition-check.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import type { CognitionDocument, CognitionRetrievalV1 } from "../../sdk/services/cognition-retrieval.ts";
import { jointApproved, parseIdentityBatch, parseJointAudit, type JointAudit } from "../../sdk/services/identity-batch.ts";
import {
  identityApproved,
  parseIdentityAssessment,
  parseIdentityAudit,
  parseIdentityProposal,
  type IdentityAudit,
} from "../../sdk/services/identity-check.ts";
import { fragment, type Actor, type Entry } from "./index.ts";
import { actorView, parseCif04 } from "./profile04.ts";
import type { socialView } from "./social.ts";
import { evaluateCognition, type EvaluateContext } from "./evolution-evaluate.ts";
import {
  asJson,
  bounded,
  findActor,
  readState,
  type AnyIdentityEligible,
  type EvolvingActor,
  type MathOps,
} from "./evolution-types.ts";

function applyRevision(
  a: EvolvingActor,
  day: number,
  math: MathOps,
  rev: { targetId: string; text: string | null },
  audit?: IdentityAudit | JointAudit,
): void {
  if (rev.text === null) return; // explicit reviewer abstention, retain pressure
  const entry = a.entries.find((e) => e.id === rev.targetId)!;
  if ((entry.kind === "identity" && !audit) || entry.text.trim() === rev.text.trim()) {
    throw Error("cognition_revision_forbidden");
  }
  const t = a.tracking.find((row) => row.targetId === entry.id)!;
  t.revisions.push({
    version: entry.version,
    text: entry.text,
    check: math.net(t.support, t.opposition),
    day,
    ledger: { groups: structuredClone(t.groups), support: t.support, opposition: t.opposition },
    ...(audit ? { audit } : {}),
  });
  const related = t.impacts.filter((i) => i.version === entry.version && i.effective > 0);
  entry.sourceIds = [...new Set(related.map((i) => i.evidenceId))];
  if (entry.kind === "epistemic") {
    entry.status = "uncertain";
    entry.confidence = 0.5;
    entry.opposingSourceIds = [];
  }
  entry.text = rev.text;
  entry.version++;
  // New proposition/version has its own evidence budget; old source sequences stay in
  // the immutable audit ledger and can never be counted again for this target.
  t.support = 0;
  t.opposition = 0;
  t.groups = {};
}

function applyBatchIdentityRevisions(
  a: EvolvingActor,
  day: number,
  math: MathOps,
  identity: AnyIdentityEligible[],
  rawIdentity: Json | undefined,
  rawAudit: Json | undefined,
): void {
  const proposals = parseIdentityBatch(rawIdentity);
  if (
    proposals.length !== identity.length ||
    proposals.some((q) => !identity.some((e) => e.target.id === q.targetId))
  ) {
    throw Error("identity_revision_forbidden");
  }
  const changes = proposals.filter((q) => q.text !== null);
  if (!changes.length) {
    if (rawAudit !== null) throw Error("identity_revision_forbidden");
    return;
  }
  const audit = parseJointAudit(rawAudit);
  if (
    audit.items.length !== changes.length ||
    changes.some((q) => {
      const target = identity.find((e) => e.target.id === q.targetId)!.target;
      return (
        q.text === target.text ||
        !target.policy.anchors.every((anchor) => q.text!.includes(anchor)) ||
        !audit.items.some((i) => i.targetId === q.targetId && i.version === target.version && i.text === q.text)
      );
    })
  ) {
    throw Error("identity_revision_forbidden");
  }
  // One veto applies to every proposed identity change; no partial personality update.
  for (const q of changes) {
    const t = a.tracking.find((x) => x.targetId === q.targetId)!;
    (t.identityAudits ??= []).push({ day, audit });
  }
  if (jointApproved(audit)) {
    for (const q of changes) applyRevision(a, day, math, q, audit);
  }
}

function applySingleIdentityRevision(
  a: EvolvingActor,
  day: number,
  math: MathOps,
  identity: AnyIdentityEligible[],
  rawIdentity: Json | undefined,
  rawAudit: Json | undefined,
): void {
  if (!identity.length) {
    if (rawIdentity !== null || rawAudit !== null) throw Error("identity_revision_forbidden");
    return;
  }
  const proposal = parseIdentityProposal(rawIdentity);
  const target = identity[0].target;
  if (proposal.targetId !== target.id) throw Error("identity_revision_forbidden");
  if (proposal.text === null) {
    if (rawAudit !== null) throw Error("identity_revision_forbidden");
    return;
  }
  const audit = parseIdentityAudit(rawAudit);
  if (
    audit.targetId !== target.id ||
    audit.version !== target.version ||
    audit.text !== proposal.text ||
    proposal.text === target.text ||
    !target.policy.anchors.every((s) => proposal.text!.includes(s))
  ) {
    throw Error("identity_revision_forbidden");
  }
  const t = a.tracking.find((x) => x.targetId === target.id)!;
  (t.identityAudits ??= []).push({ day, audit });
  if (identityApproved(audit)) applyRevision(a, day, math, proposal, audit);
}

export function commitCognitionReview(
  s: Json,
  request: Json,
  candidate: Json,
  opts: {
    schemaVersion: number;
    identityEnabled: boolean;
    batchEnabled: boolean;
    evalCtx: EvaluateContext;
  },
) {
  const r = object(request) as unknown as CheckRequest;
  const p = object(candidate);
  const assessment = opts.identityEnabled
    ? parseIdentityAssessment(p.assessment)
    : { l2: parseAssessment(p.assessment), identityImpacts: [] };
  const { a, eligible, identity } = evaluateCognition(
    findActor(readState(s, opts.schemaVersion), r.actorId),
    r,
    assessment.l2,
    assessment.identityImpacts,
    opts.evalCtx,
  );

  const revisions = parseRevisions(p.revisions);
  if (
    new Set(revisions.map((rev) => rev.targetId)).size !== revisions.length ||
    revisions.length !== eligible.length ||
    revisions.some((rev) => !eligible.some((e) => e.target.id === rev.targetId))
  ) {
    throw Error("cognition_revision_forbidden");
  }
  for (const rev of revisions) applyRevision(a, r.day, opts.evalCtx.math, rev);

  if (opts.batchEnabled) {
    applyBatchIdentityRevisions(a, r.day, opts.evalCtx.math, identity, p.identity, p.audit);
  } else if (opts.identityEnabled) {
    applySingleIdentityRevision(a, r.day, opts.evalCtx.math, identity, p.identity, p.audit);
  }

  a.nextDay++;
  return [{ type: "cognition.reviewed", payload: asJson({ actor: a }) }];
}

export function createCognitionSource(opts: {
  schemaVersion: number;
  readDomain: () => Json;
  deferred: Map<string, Actor>;
  retrieval?: CognitionRetrievalV1;
  profiles?: ReturnType<typeof parseCif04>;
  perception?: ReturnType<typeof socialView>;
}): ContextSourceV1 {
  return {
    read(q) {
      if (q.scope !== "actor" || !q.visibleCharacterIds.includes(q.actorId)) {
        throw Error("cif_actor_unavailable");
      }
      const snapshot = readState(opts.readDomain(), opts.schemaVersion);
      if (opts.deferred.has(q.actorId) && !snapshot.actors.some((a) => a.actorId === q.actorId)) return [];
      const a = findActor(snapshot, q.actorId);
      if (!opts.retrieval) return a.entries.map((e) => fragment(a.actorId, e));

      const identity = a.entries.filter((e) => e.kind === "identity");
      const profile = opts.profiles?.get(a.actorId);
      const observer = opts.perception?.view(q.actorId);
      const query = observer ? { ...q, visibleCharacterIds: q.visibleCharacterIds.map(observer.label) } : q;
      const view = profile && actorView(profile, query, observer);

      const documents: CognitionDocument[] = [];
      const optional = new Map<string, Entry>();
      for (const e of a.entries) {
        if (e.kind === "identity" || (view && !view.include(e))) continue;
        if (
          !view &&
          observer &&
          e.kind === "social" &&
          e.targetId !== "player" &&
          !observer.recognizes(e.targetId) &&
          !q.playerText.includes(e.targetId)
        ) {
          continue;
        }
        optional.set(e.id, e);
        documents.push({
          id: e.id,
          kind: e.kind,
          text: e.text,
          ...(e.kind === "social" ? { targetId: e.targetId } : {}),
        });
      }

      const limit = Math.min(32, 128 - identity.length);
      const hits = opts.retrieval.rank(structuredClone(query), structuredClone(documents), limit);
      if (
        !Array.isArray(hits) ||
        hits.length > limit ||
        new Set(hits.map((h) => h?.id)).size !== hits.length ||
        hits.some((h) => !h || !optional.has(h.id) || !bounded(h.score, 0, 1))
      ) {
        throw Error("cognition_retrieval_invalid");
      }
      const selected = hits.map((h) => {
        const e = optional.get(h.id)!;
        const row = fragment(a.actorId, e);
        return {
          ...row,
          text: (view?.label(e) ?? "") + row.text,
          priority: Math.round(50 + 49 * h.score),
        };
      });
      return [...identity.map((e) => fragment(a.actorId, e)), ...selected, ...(view?.references ?? [])];
    },
  };
}
