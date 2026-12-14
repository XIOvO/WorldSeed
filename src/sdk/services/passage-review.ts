import type { Access } from "./places.ts";

export const PASSAGE_REVIEW_V1 = "world.passage-review.v1";
export const REVIEWED_DEPARTURE = "move.reviewed-depart";
export const NAVIGATION_COMPLETION_V1 = "world.activity-completion.navigation.v1";

export type PassageRequest = {
  origin: string;
  departure: { date: string; time: string; surroundings: string };
  destination: string;
  seconds: number;
  arrival: Access;
  day: string;
  publicPlans: { time: string; title: string }[];
  presentAtOrigin: string[];
  carried: { id: string; name: string }[];
  intent: string;
};

export type PassageVerdict = {
  decision: "allow" | "deny" | "clarify";
  reason: string;
  usedItemIds: string[];
};

/** A recommendation for one adjacent step. Never grants persistent access. */
export interface PassageReviewerV1 {
  review(request: Readonly<PassageRequest>, signal?: AbortSignal): Promise<PassageVerdict>;
}

export function validateVerdict(raw: unknown, carried: readonly string[]): PassageVerdict {
  const v = raw as Partial<PassageVerdict> | null;
  if (!v || Object.keys(v).length !== 3 || (v.decision !== "allow" && v.decision !== "deny" && v.decision !== "clarify")
    || typeof v.reason !== "string" || !v.reason.trim() || v.reason.length > 160 || /[\x00-\x1f]/.test(v.reason)
    || !Array.isArray(v.usedItemIds) || new Set(v.usedItemIds).size !== v.usedItemIds.length
    || !v.usedItemIds.every(id => carried.includes(id))) throw Error("passage_review_invalid");
  return { decision: v.decision, reason: v.reason.trim(), usedItemIds: [...v.usedItemIds] };
}
