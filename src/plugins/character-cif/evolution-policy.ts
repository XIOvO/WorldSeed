import type { Json } from "../../sdk/index.ts";
import type { CheckPolicy, CheckTarget } from "../../sdk/services/cognition-check.ts";
import type { IdentityPolicy, IdentityTarget, L2Change } from "../../sdk/services/identity-check.ts";
import type { Actor } from "./index.ts";
import {
  bounded,
  invalid,
  policyKey,
  validId,
  type EvolvingActor,
} from "./evolution-types.ts";

const IDENTITY_FLOOR: Record<string, number> = {
  expression: 100,
  commitment: 140,
  dream: 140,
  "possible-self": 140,
  "self-model": 180,
  needs: 200,
  values: 240,
  "core-schema": 240,
  appraisal: 180,
};

export interface ParsedPolicies {
  policies: Map<string, CheckPolicy>;
  identityPolicies: Map<string, IdentityPolicy>;
}

function validateIdentityPolicy(p: IdentityPolicy, target: Extract<Actor["entries"][number], { kind: "identity" }>): void {
  const core = target.section === "values" || target.section === "core-schema" || target.section === "needs";
  const deep = core || target.section === "self-model" || target.section === "appraisal";
  if (
    p.threshold < (IDENTITY_FLOOR[target.section] ?? 240) ||
    p.groups.some((g) => g.capacity >= p.threshold) ||
    !Array.isArray(p.anchors) ||
    !p.anchors.length ||
    p.anchors.length > 8 ||
    p.anchors.some((s) => typeof s !== "string" || s.length < 2 || s.length > 500 || !target.text.includes(s)) ||
    !Number.isSafeInteger(p.minGroups) ||
    p.minGroups < (core ? 5 : deep ? 4 : 3) ||
    p.minGroups > p.groups.length ||
    !Number.isSafeInteger(p.minDays) ||
    p.minDays < (core ? 6 : deep ? 4 : 3) ||
    p.minDays > 365 ||
    !Number.isSafeInteger(p.minSpanDays) ||
    p.minSpanDays < Math.max(p.minDays - 1, core ? 14 : deep ? 7 : 4) ||
    p.minSpanDays > 3650
  ) {
    throw Error("identity_policy_invalid");
  }
  if (
    p.groups.filter((g) => g.capacity > 15).length < p.minGroups ||
    p.groups.reduce((sum, g) => sum + g.capacity, 0) <= 5 * p.minDays
  ) {
    throw Error("cognition_threshold_unreachable");
  }
}

export function parseEvolutionPolicies(
  initial: Actor[],
  rawPolicies: unknown,
  rawIdentityPolicies: unknown,
  identityEnabled: boolean,
): ParsedPolicies {
  if (!Array.isArray(rawPolicies) || rawPolicies.length > 8192) invalid();
  const extra = identityEnabled ? rawIdentityPolicies : [];
  if (!Array.isArray(extra) || extra.length > 8192) invalid();

  const policies = new Map<string, CheckPolicy>();
  const identityPolicies = new Map<string, IdentityPolicy>();
  const extraSet = new Set(extra as unknown[]);

  for (const raw of [...(rawPolicies as Json[]), ...(extra as Json[])] as unknown as CheckPolicy[]) {
    if (
      !raw ||
      typeof raw.actorId !== "string" ||
      !validId(raw.targetId) ||
      !bounded(raw.threshold, 1, 300) ||
      !Array.isArray(raw.groups) ||
      !raw.groups.length ||
      raw.groups.length > 32
    ) {
      invalid();
    }
    const target =
      initial.find((a) => a.actorId === raw.actorId)?.entries.find((e) => e.id === raw.targetId) ?? invalid();
    const k = policyKey(raw.actorId, raw.targetId);
    if (policies.has(k)) invalid();

    const seen = new Set<string>();
    for (const g of raw.groups) {
      if (
        !g ||
        !validId(g.id) ||
        typeof g.description !== "string" ||
        !g.description.trim() ||
        g.description.length > 500 ||
        !bounded(g.capacity, 1, 150) ||
        seen.has(g.id)
      ) {
        invalid();
      }
      seen.add(g.id);
    }

    // The ceiling is asymptotic: equality is not attainable at finite evidence weight.
    if (raw.threshold >= raw.groups.reduce((sum, g) => sum + g.capacity, 0)) {
      throw Error("cognition_threshold_unreachable");
    }

    if (target.kind === "identity") {
      if (!identityEnabled || !extraSet.has(raw)) invalid();
      const p = raw as IdentityPolicy;
      validateIdentityPolicy(p, target);
      identityPolicies.set(k, structuredClone(p));
    } else if (extraSet.has(raw)) {
      invalid();
    }

    policies.set(k, structuredClone(raw));
  }

  return { policies, identityPolicies };
}

export function readTargets(a: EvolvingActor, parsed: ParsedPolicies): CheckTarget[] {
  return a.tracking
    .filter((t) => !parsed.identityPolicies.has(policyKey(a.actorId, t.targetId)))
    .map((t) => {
      const e = a.entries.find((entry) => entry.id === t.targetId)!;
      if (e.kind === "identity") return invalid();
      return {
        id: e.id,
        kind: e.kind,
        text: e.text,
        version: e.version,
        policy: structuredClone(parsed.policies.get(policyKey(a.actorId, e.id))!),
        ledger: { groups: structuredClone(t.groups), support: t.support, opposition: t.opposition },
      };
    });
}

export function readIdentityTargets(a: EvolvingActor, parsed: ParsedPolicies): IdentityTarget[] {
  return a.tracking
    .filter((t) => parsed.identityPolicies.has(policyKey(a.actorId, t.targetId)))
    .map((t) => {
      const e = a.entries.find((entry) => entry.id === t.targetId)!;
      if (e.kind !== "identity") return invalid();
      return {
        id: e.id,
        kind: "identity",
        section: e.section,
        text: e.text,
        version: e.version,
        policy: structuredClone(parsed.identityPolicies.get(policyKey(a.actorId, e.id))!),
        ledger: { groups: structuredClone(t.groups), support: t.support, opposition: t.opposition },
      };
    });
}

export function readL2Changes(a: EvolvingActor, day: number, parsed: ParsedPolicies): L2Change[] {
  return a.tracking
    .filter((t) => !parsed.identityPolicies.has(policyKey(a.actorId, t.targetId)))
    .flatMap((t) =>
      t.revisions.map((r, i) => ({
        targetId: t.targetId,
        version: r.version + 1,
        day: r.day,
        before: r.text,
        after: t.revisions[i + 1]?.text ?? a.entries.find((e) => e.id === t.targetId)!.text,
        evidenceIds: [
          ...new Set(
            t.impacts.filter((x) => x.version === r.version && x.effective > 0).map((x) => x.evidenceId),
          ),
        ],
      })),
    )
    .filter((r) => r.day < day)
    .sort((x, y) => y.day - x.day || x.targetId.localeCompare(y.targetId, "en"))
    .slice(0, 16);
}
