import type { Pack } from "../worlds/wsp/format.ts";
import type { StoryFlagsV1 } from "../sdk/services/story-rules.ts";

export type Arc = {
  first: string;
  next: string;
  lead: string;
  partner: string;
  label: string;
  guidance: string;
  firstPrompt: string;
  invitation?:(text:string)=>boolean;
  declined?:(text:string)=>boolean;
  acceptLabel?:string;
  attribution?: string;
  earlyGreeting?: string;
  nextPrompt: string;
  firstLine: string;
  nextLine: string;
  result: string;
};
export type Step = {
  label: string;
  event: string;
  place: string;
  at: string;
  lead: string;
  partner: string;
  stage: "start" | "talk" | "join" | "joined";
  move?: string;
  wait?: number;
  cursor?:string;
  choice?:{token:string;label:string};

};
export function opportunity(pack: Pack | null | undefined, arc: Arc | undefined, date: string) {
  if (!pack || !arc) return;
  const first = pack.events.find((e) => e.id === arc.first),
    next = pack.events.find((e) => e.id === arc.next);
  if (!first?.at?.startsWith(date + "T") || !next?.at?.startsWith(date + "T")) return;
  const lead = pack.characters.find((c) => c.id === arc.lead)?.name;
  const partner = pack.characters.find((c) => c.id === arc.partner)?.name;
  const place = (id: string) => pack.locations.find((l) => l.id === id)?.name;
  if (!lead || !partner || !place(first.location) || !place(next.location)) return;
  return { first, next, lead, partner, place };
}
export function stepFor(
  pack: Pack,
  arc: Arc | undefined,
  flags: StoryFlagsV1,
  view: {
    clock: { date: string; time: string } | null;
    location: string;
    exits: string[];
    opening: { current: { answers: Record<string, string> } | null };
  },
  graph?: Record<string, string[]>,
): Step | undefined {
  if (!arc || view.opening.current?.answers["opening-arc"] !== arc.first || !view.clock) return;
  if(flags.definition("path-declined") && flags.changes("path-declined").at(-1)?.value)return;
  const joined = flags.changes("path-joined").at(-1)?.value === true;
  const date = view.opening.current.answers["start-date"];
  const plan = opportunity(pack, arc, date);
  if (!plan || (!joined && date !== view.clock.date)) return;
  const started = flags.changes("path-started").at(-1);
  const exchanged = flags.changes("path-exchanged").at(-1);
  const talked = started && exchanged && exchanged.sourceEventId > started.sourceEventId;
  const stage = joined ? "joined" : talked ? "join" : started ? "talk" : "start";
  const e = stage === "join" || joined ? plan.next : plan.first;
  const place = plan.place(e.location)!;
  const delta = (Date.parse(e.at + "Z") - Date.parse(view.clock.date + "T" + view.clock.time + "Z")) / 1000;
  if (
    !joined &&
    (delta <= -1800 || (stage === "talk" && view.clock.date + "T" + view.clock.time >= plan.next.at))
  )
    return;
  const step: Step = {
    stage,
    partner: plan.partner,
    lead: plan.lead,
    event: e.id,
    place,
    at: e.at,
    label: joined
      ? arc.result
      : stage === "talk"
        ? "在" + place + "和" + plan.partner + "聊聊自己的看法"
        : e.at.slice(11, 16) + " · 前往" + place + "与" + plan.lead + "会合",
  };
  if (joined) return step;
  if (view.location === place) {
    if (delta > 0) step.wait = delta;
    return step;
  }
  const queue = view.exits.map((x) => [x, x]),
    visited = new Set([view.location]);
  for (const [id, first] of queue) {
    if (visited.has(id)) continue;
    visited.add(id);
    if (id === place) {
      step.move = first;
      break;
    }
    for (const next of graph?.[id] ?? []) queue.push([next, first]);
  }
  return step;
}
