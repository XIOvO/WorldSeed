import type { Assessment, CheckRequest, Impact } from "../../sdk/services/cognition-check.ts";
import {
  readIdentityTargets,
  readTargets,
  type ParsedPolicies,
} from "./evolution-policy.ts";
import {
  bounded,
  invalid,
  policyKey,
  type AnyEligible,
  type AnyIdentityEligible,
  type AuditedImpact,
  type EvolvingActor,
  type MathOps,
  type ReviewEvidence,
} from "./evolution-types.ts";

export interface EvaluateContext {
  parsed: ParsedPolicies;
  math: MathOps;
  limit: number;
  readOwned: (actorId: string) => ReviewEvidence[];
  dayEvidence: (a: EvolvingActor, r: CheckRequest) => ReviewEvidence[];
}

function applyImpacts(
  a: EvolvingActor,
  request: CheckRequest,
  ordered: Impact[],
  refs: Map<string, ReviewEvidence>,
  ctx: EvaluateContext,
): Set<string> {
  const touched = new Set<string>();
  const batch = new Set<string>();

  for (const impact of ordered) {
    const t = a.tracking.find((row) => row.targetId === impact.targetId);
    const policy = ctx.parsed.policies.get(policyKey(a.actorId, impact.targetId));
    const source = refs.get(impact.evidenceId);
    const group = policy?.groups.find((g) => g.id === impact.groupId);
    if (!t || !group || !source) throw Error("cognition_evidence_invalid");

    // Multiple L1 entries or two utterances from one world fact are not independent evidence.
    const unit = JSON.stringify([impact.targetId, source.sourceSequence]);
    if (batch.has(unit)) throw Error("cognition_evidence_invalid");
    batch.add(unit);
    if (t.impacts.some((i) => i.sequence === source.sourceSequence)) continue;

    const weight = ctx.math.weight(impact.diagnosticity, impact.credibility, impact.novelty);
    if (!bounded(weight, 0, 100)) throw Error("cognition_math_invalid");

    const counts = Object.hasOwn(t.groups, group.id) ? t.groups[group.id] : { support: 0, oppose: 0 };
    const before = counts[impact.direction];
    const effective = ctx.math.sat(before + weight, group.capacity) - ctx.math.sat(before, group.capacity);
    if (!bounded(effective, 0, group.capacity)) throw Error("cognition_math_invalid");

    // Opposing evidence must remain effective even if the same group has accumulated support.
    Object.defineProperty(t.groups, group.id, {
      value: { ...counts, [impact.direction]: before + weight },
      enumerable: true,
      writable: true,
      configurable: true,
    });
    t[impact.direction === "support" ? "support" : "opposition"] += effective;

    const version = a.entries.find((e) => e.id === t.targetId)!.version;
    t.impacts.push({
      ...impact,
      sequence: source.sourceSequence,
      version,
      weight,
      effective,
      day: request.day,
    });
    if (impact.direction === "oppose" && effective > 0) touched.add(t.targetId);
  }
  return touched;
}

function appendReportedClaims(
  a: EvolvingActor,
  knowledge: Assessment["knowledge"],
  refs: Map<string, ReviewEvidence>,
): void {
  for (const claim of knowledge) {
    const source = refs.get(claim.evidenceId);
    if (
      !source ||
      ("literalPlayerStatements" in source
        ? !source.literalPlayerStatements.some((s) => s.includes(claim.quote))
        : !source.text.includes(claim.quote) || source.speaker.kind !== "player")
    ) {
      throw Error("cognition_evidence_invalid");
    }
    const id = "reported-" + source.sourceSequence;
    const text = "玩家曾说：“" + claim.quote + "”（尚未独立证实）";
    if (
      a.entries.some(
        (e) => e.id === id || (e.kind === "epistemic" && e.text.normalize("NFKC") === text.normalize("NFKC")),
      )
    ) {
      continue;
    }
    // Full diary/evidence remains durable; optional new claim indexes must not prevent
    // the actor's existing cognition from evolving when the authored/context limit is full.
    if (a.entries.length >= 256) continue;
    a.entries.push({
      id,
      version: 1,
      kind: "epistemic",
      text,
      status: "uncertain",
      confidence: 0.5,
      opposingSourceIds: [],
      sourceIds: [source.id],
    });
  }
}

function collectEligibleL2(
  a: EvolvingActor,
  touched: Set<string>,
  ctx: EvaluateContext,
): AnyEligible[] {
  const eligible: AnyEligible[] = [];
  for (const target of readTargets(a, ctx.parsed)) {
    const check = ctx.math.net(target.ledger.support, target.ledger.opposition);
    if (!touched.has(target.id) || check + 1e-9 < target.policy.threshold) continue;
    const ledger = a.tracking.find((t) => t.targetId === target.id)!;
    const recent = ledger.impacts
      .filter((i) => i.version === target.version && i.effective > 0)
      .sort((x, y) => y.effective - x.effective || x.sequence - y.sequence)
      .slice(0, 32);
    const owned = new Map(ctx.readOwned(a.actorId).map((e) => [e.id, e]));
    eligible.push({
      target,
      check,
      evidence: recent.map((i) => owned.get(i.evidenceId) ?? invalid()),
      reasons: recent.map((i) => i.direction + ": " + i.reason),
    });
  }
  return eligible;
}

function collectEligibleIdentity(
  a: EvolvingActor,
  touched: Set<string>,
  ctx: EvaluateContext,
): AnyIdentityEligible[] {
  const identity: AnyIdentityEligible[] = [];
  for (const target of readIdentityTargets(a, ctx.parsed)) {
    const t = a.tracking.find((row) => row.targetId === target.id)!;
    const check = ctx.math.net(t.support, t.opposition);
    if (!touched.has(target.id) || check + 1e-9 < target.policy.threshold) continue;

    const epoch = t.impacts.filter((i) => i.version === target.version && i.effective > 0);
    const winning = target.policy.groups.filter(
      (g) =>
        ctx.math.net(
          ctx.math.sat(t.groups[g.id]?.support ?? 0, g.capacity),
          ctx.math.sat(t.groups[g.id]?.oppose ?? 0, g.capacity),
        ) >= 15,
    );
    const days = new Map<number, number>();
    for (const i of epoch) {
      if (i.direction === "oppose" && winning.some((g) => g.id === i.groupId)) {
        days.set(i.day, (days.get(i.day) ?? 0) + i.effective);
      }
    }
    const significant = [...days]
      .filter(([, value]) => value >= 5)
      .map(([day]) => day)
      .sort((x, y) => x - y);
    const spanDays = significant.length ? significant.at(-1)! - significant[0] : 0;
    if (
      winning.length < target.policy.minGroups ||
      significant.length < target.policy.minDays ||
      spanDays < target.policy.minSpanDays
    ) {
      continue;
    }

    const owned = new Map(ctx.readOwned(a.actorId).map((e) => [e.id, e]));
    // Select strongest source per winning group/day before filling the bounded audit input.
    const ranked = [...epoch].sort((x, y) => y.effective - x.effective || x.sequence - y.sequence);
    const selected = new Map<number, AuditedImpact>();
    for (const g of winning) {
      const i = ranked.find((item) => item.groupId === g.id && item.direction === "oppose");
      if (i) selected.set(i.sequence, i);
    }
    for (const d of significant) {
      if (selected.size >= 32) break;
      const i = ranked.find((item) => item.day === d && item.direction === "oppose");
      if (i) selected.set(i.sequence, i);
    }
    for (const i of ranked) {
      if (selected.size >= 32) break;
      selected.set(i.sequence, i);
    }
    const records = [...selected.values()];
    identity.push({
      target,
      check,
      groups: winning.length,
      days: significant.length,
      spanDays,
      evidence: records.map((i) => owned.get(i.evidenceId) ?? invalid()),
      reasons: records.map((i) => i.direction + ": " + i.reason),
    });
  }

  identity.sort(
    (x, y) =>
      y.check / y.target.policy.threshold - x.check / x.target.policy.threshold ||
      x.target.id.localeCompare(y.target.id, "en"),
  );
  return identity.slice(0, ctx.limit);
}

export function evaluateCognition(
  original: EvolvingActor,
  request: CheckRequest,
  assessment: Assessment,
  identityImpacts: Impact[],
  ctx: EvaluateContext,
) {
  const a = structuredClone(original);
  const refs = new Map(ctx.dayEvidence(a, request).map((e) => [e.id, e]));
  if (
    assessment.impacts.some((i) => ctx.parsed.identityPolicies.has(policyKey(a.actorId, i.targetId))) ||
    identityImpacts.some((i) => !ctx.parsed.identityPolicies.has(policyKey(a.actorId, i.targetId)))
  ) {
    throw Error("identity_target_forbidden");
  }

  const ordered = [...assessment.impacts, ...identityImpacts].sort(
    (x, y) =>
      (refs.get(x.evidenceId)?.sourceSequence ?? 0) - (refs.get(y.evidenceId)?.sourceSequence ?? 0) ||
      x.targetId.localeCompare(y.targetId, "en"),
  );
  const touched = applyImpacts(a, request, ordered, refs, ctx);
  appendReportedClaims(a, assessment.knowledge, refs);

  return {
    a,
    eligible: collectEligibleL2(a, touched, ctx),
    identity: collectEligibleIdentity(a, touched, ctx),
  };
}
