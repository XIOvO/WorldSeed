import { randomUUID } from "node:crypto";
import { PASSAGES_V1, type PassagesV1 } from "../sdk/services/places.ts";
import { WORLD_CALENDAR_V1, type WorldCalendarV1 } from "../sdk/services/calendar.ts";
import { INVENTORY_V1, type InventoryV1 } from "../sdk/services/inventory.ts";
import { PASSAGE_REVIEW_V1, REVIEWED_DEPARTURE, NAVIGATION_COMPLETION_V1, validateVerdict,
  type PassageReviewerV1, type PassageVerdict } from "../sdk/services/passage-review.ts";
import { planActivityDuration } from "./activity-clock.ts";
import { createTimedActionSession } from "./timed-action.ts";
import { TRAVEL_V1, type TravelV1 } from "../sdk/services/timed-action.ts";

type Host = Parameters<typeof createTimedActionSession>[0];
type Session = ReturnType<typeof createTimedActionSession>;

/** One explicit CLI action at a time. No interpreter state survives a save switch. */
async function act(host: Host, run: (session: Session) => ReturnType<Session["continueTravel"]>) {
  const session = createTimedActionSession(host);
  try { return await run(session); }
  finally { session.close(); }
}

export function depart(host: Host, destination: string) {
  // Preserve the domain's specific closed/unreachable error before the generic action validation.
  host.service<TravelV1>(TRAVEL_V1)!.duration(destination);
  return act(host, session => session.explicit({ kind: "move", destination }));
}

/** Routine movement and egress are free of model calls. An approval is valid for this departure only. */
export async function attemptPassage(host: Host, destination: string, intent = "", signal?: AbortSignal): Promise<PassageVerdict> {
  signal?.throwIfAborted();
  const passages = host.service<PassagesV1>(PASSAGES_V1);
  const here = passages?.current();
  if (!passages || !here) throw Error("passage_unavailable");
  const path = passages.paths().find(p => p.destination === destination);
  if (!path) throw Error("destination_unreachable");
  if (path.allowed) {
    await depart(host, destination);
    return { decision: "allow", reason: "", usedItemIds: [] };
  }
  const reviewer = host.service<PassageReviewerV1>(PASSAGE_REVIEW_V1);
  const clarify = (reason: string): PassageVerdict => ({ decision: "clarify", reason, usedItemIds: [] });
  const { arrival, seconds } = path;
  if (!reviewer) return clarify(destination + "按日程抵达时关闭，" + (arrival.hours ?? "当日不开放") +
    "，未出发。未启用情境判断，可在启用 --review 的组合中尝试。");
  if (intent.length > 500) return clarify("请把行动说明缩短到 500 字以内。");

  // Only explicitly referenced belongings, including objects in a carried bag, are relevant.
  const held = host.service<InventoryV1>(INVENTORY_V1)?.view().carried ?? [];
  const refs = [...intent.matchAll(/@([\p{L}\p{N}_.-]+)/gu)].map(m => m[1]);
  if (refs.some(id => !held.some(item => item.id === id))) return clarify("提到的物品未随身携带，请检查物品编号。");
  const carried = held.filter(i => refs.includes(i.id) || intent.includes(i.name)).map(({ id, name }) => ({ id, name }));
  if (carried.length > 6) return clarify("一次行动请最多引用六件物品。");
  const day = host.service<WorldCalendarV1>(WORLD_CALENDAR_V1)!.on(arrival.date);
  const travel = host.service<TravelV1>(TRAVEL_V1)!;
  const id = randomUUID();
  const { steps } = planActivityDuration(host, 0, 0, { id, label: "Travel to " + destination,
    seconds, completionService: NAVIGATION_COMPLETION_V1 });
  steps.push({ type: REVIEWED_DEPARTURE, mode: "prepared", payload: { id, origin: here.id, destination, seconds,
    date: arrival.date, time: arrival.time, status: arrival.status } });
  const plan = host.prepareGroup({ id, steps }, signal);
  if (plan.kind === "committed") return { decision: "allow", reason: "", usedItemIds: [] };
  try {
    const ids = carried.map(item => item.id);
    const raw = await reviewer.review({ origin: here.id, destination, seconds, arrival, day: day.label,
      departure: { date: here.date, time: here.time, surroundings: here.description },
      publicPlans: day.activities.slice(0, 2).map(({ time, title }) => ({ time, title })),
      presentAtOrigin: travel.visible().slice(0, 8), carried, intent }, signal);
    signal?.throwIfAborted();
    const verdict = validateVerdict(raw, ids);
    if (verdict.decision === "allow") host.executeGroup(plan.ticket, [null, "allow"]);
    return verdict;
  } finally { host.cancelGroup(plan.ticket); }
}

export function finishJourney(host: Host) {
  return act(host, session => session.continueTravel());
}

export function speakHere(host: Host, actor: string, text: string) {
  return act(host, session => session.speak(actor, text));
}
