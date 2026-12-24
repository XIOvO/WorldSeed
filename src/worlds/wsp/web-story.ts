import { openingIndependentActivityNavigation } from "../../plugins/navigation/timed.ts";
import { sceneSchedulePlugin, type RoutineSpec } from "../../plugins/schedule/index.ts";
import { PHONE_V1 } from "../../sdk/services/phone.ts";
import { OPENING_V1 } from "../../sdk/services/opening.ts";
import type { Json, WorldProfile } from "../../sdk/index.ts";
import { STORY_OUTCOMES_V1 } from "../../sdk/services/story-lifecycle.ts";
import type { RuleStoryNode, FlagBinding } from "../../sdk/services/story-rules.ts";
import { storyLifecycle } from "../../plugins/story/lifecycle.ts";
import { hookBoard, hookReadiness, READY, OFFERS, type Hook } from "../../plugins/wsp-hooks/index.ts";
import { withStoryFlags, withStoryRules, withUnifiedStory } from "../story-world.ts";
import { withGm } from "../gm-campus.ts";
import { PHONE_OPPORTUNITY } from "../../sdk/services/phone.ts";
import { declaredActionWorld } from "../declared-action-campus.ts";
import type { Pack } from "./format.ts";

// Only add actual, declared edges along the paths to story locations.
export function storyPlaces(
  pack: Pack,
  graph: Record<string, string[]>,
  times: Record<string, Record<string, number>>,
  aliases: Record<string, string>,
) {
  const original = new Set(Object.keys(graph));
  const names = new Map<string, string>(pack.locations.map((l) => [l.id, aliases[l.id] ?? l.name]));
  const routes = new Map<string, string[]>();
  for (const [id, name] of names) if (Object.hasOwn(graph, name)) routes.set(id, [id]);
  const locations = new Map(pack.locations.map((l) => [l.id, l]));
  for (const [id, path] of routes)
    for (const next of locations.get(id)?.exits ?? []) {
      if (!routes.has(next) && names.has(next)) routes.set(next, [...path, next]);
    }
  const used = new Set<string>();
  for (const h of [...pack.hooks, ...pack.events.filter((e) => e.at), ...pack.characters])
    for (const id of routes.get(h.location) ?? []) used.add(id);
  for (const id of used) {
    const name = names.get(id)!;
    if (!Object.hasOwn(graph, name)) {
      graph[name] = [];
      times[name] = {};
    }
  }
  for (const id of used) {
    const l = locations.get(id)!;
    const from = names.get(id)!;
    for (const other of l.exits ?? []) {
      const to = names.get(other)!;
      if (
        (original.has(from) && original.has(to)) ||
        !used.has(other) ||
        from === to ||
        graph[from].includes(to) ||
        !l.travelSeconds
      )
        continue;
      graph[from].push(to);
      times[from][to] = l.travelSeconds;
    }
  }
  return names;
}

export function webStory(base: WorldProfile, pack: Pack, places: Map<string, string>, arc?:{first:string;next:string;partner:string}, routines: RoutineSpec[] = []) {
  const bindings: (FlagBinding & { notBefore?: string })[] = [];
  for (const f of pack.flags) {
    const at = pack.calendar.find((c) => c.id === f.notice)?.at;
    if (at)
      for (const event of ["opening.confirmed", "clock.advanced", "clock.day-ended"])
        bindings.push({ event, flag: f.id, value: true, notBefore: at });
  }
  const nav = base.plugins.find((p) => p.module.id === "navigation")!.config as {
    locations: Record<string, string[]>;
    positions: Record<string, string>;
  };
  const names = new Map<string, string>(pack.characters.map((c) => [c.id, c.name]));
  const actors = (row: Pack["hooks"][number]) =>
    (row.participants ?? []).map((id: string) => names.get(id) ?? id);
  const board: Hook[] = [];
  const appointments: Json[] = [];
  const linked = new Set(pack.hooks.map((h) => h.event));
  for (const e of pack.events) {
    const place = places.get(e.location);
    if (e.at && !linked.has(e.id) && place && Object.hasOwn(nav.locations, place)) {
      const participants: string[] = actors(e);
      if (!participants.length) continue;
      const gates = [
        ...(e.requires ?? []).map((flag:string)=>({flag,equals:true})),
        ...(e.excludes ?? []).map((flag:string)=>({flag,equals:false})),
      ];
      appointments.push({ place, at: e.at, actors: participants, event: e.id, gates });
      if (participants.length >= 2)
        board.push({
          id: "meeting:" + e.id,
          title: "现场相遇",
          location: place,
          participants,
          opens: e.at,
          closes: new Date(Date.parse(e.at + "Z") + 1800000).toISOString().slice(0, 19),
          choices: [],
          gates,
          priority: 0,
        });
    }
  }
  const nodes: RuleStoryNode[] = [],
    life: Json[] = [];
  const owner = new Map<string, string>();
  for (const h of pack.hooks) for (const result of h.outcomes) owner.set(result, h.id);
  for (const h of pack.hooks) {
    const outcomes = pack.outcomes.filter((o) => h.outcomes.includes(o.id));
    const gates = [...h.requires, ...h.excludes].map((flag) => ({ flag, equals: h.requires.includes(flag) }));
    const requires = h.after.map((key: string) => ({
      service: STORY_OUTCOMES_V1,
      id: owner.get(key) + "-" + key,
    }));
    nodes.push({
      id: h.id,
      opens: h.opens,
      closes: h.closes,
      ...(requires.length ? { requires } : {}),
      ...(gates.length ? { when: { all: gates } } : {}),
    });
    const choices = outcomes.map((o) => {
      for (const flag of o.setFlags)
        bindings.push({ event: "wsp.chosen", where: { id: h.id, result: o.id }, flag, value: true });
      return { value: o.id, label: String(o.action || o.text).slice(0, Math.max(1, 86 - h.title.length)) };
    });
    appointments.push({
      place: places.get(h.location)!,
      at: h.opens,
      until: h.closes,
      actors: actors(h),
      id: h.id,
      gates,
      after: h.after.map((key: string) => ({ id: owner.get(key)!, key })),
    });
    board.push({
      id: h.id,
      title: h.title,
      requester: names.get(h.requester) ?? actors(h)[0],
      location: places.get(h.location)!,
      participants: actors(h),
      closes: h.closes,
      priority: h.priority,
      choices,
      gates,
    });
    life.push({
      id: h.id,
      condition: h.id,
      attempts: 1,
      deadline: h.closes,
      effects: [
        { event: "wsp.presented", entity: h.id, effect: "activate" },
        { event: "wsp.waited", entity: h.id, effect: "wait" },
        {
          event: "wsp.chosen",
          entity: h.id,
          effect: "resolve",
          results: Object.fromEntries(outcomes.map((o) => [o.id, o.text])),
        },
      ],
    });
  }
  const extra: {id:string;kind:"boolean";initial:boolean}[]=[];
  const first = arc && board.find(h=>h.id==="meeting:"+arc.first);
  const partner = arc && names.get(arc.partner);
  if (arc && first && partner && board.some(h=>h.id==="meeting:"+arc.next)) {
    for(const id of ["path-started","path-exchanged","path-declined","path-joined"]) extra.push({id,kind:"boolean",initial:false});
    bindings.push(
      {event:"wsp.introduced",where:{id:first.id,stage:"start"},flag:"path-started",value:true},
      {event:"wsp.reacted",where:{id:first.id,closing:"yes"},flag:"path-exchanged",value:true,notBefore:first.opens},
      {event:"wsp.responded",where:{id:first.id,answer:"decline"},flag:"path-declined",value:true},
      {event:"wsp.responded",where:{id:"meeting:"+arc.next,answer:"decline"},flag:"path-declined",value:true},
      {event:"wsp.responded",where:{id:"meeting:"+arc.next,answer:"accept"},flag:"path-joined",value:true}
    );
  }
  const flags = withStoryFlags(
    base,
    [...pack.flags.map((f) => ({ id: f.id, kind: "boolean" as const, initial: !!f.initial })),...extra],
    bindings,
  );
  const managed = {
    ...flags,
    plugins: [
      ...flags.plugins,
      { module: hookReadiness, config: board },
      { module: storyLifecycle(READY), config: { readiness: READY, nodes: life } },
    ],
  };
  const story = withUnifiedStory(withStoryRules(managed, nodes, { flags: true }, [STORY_OUTCOMES_V1]));
  // Model decisions may read resolved outcomes. Mount story services after opening, before decisions.
  const plugins = [...story.plugins];
  const services = plugins.splice(base.plugins.length);
  const opening = plugins.findIndex((p) => p.module.provides.includes(OPENING_V1));
  if (opening < 0) throw Error("web_story_opening_required");
  const index = plugins.findIndex((p) => p.module.id === "navigation");
  plugins[index] = { ...plugins[index], module: openingIndependentActivityNavigation };
  const clock = plugins.find((p) => p.module.id === "day-clock")!.config as { secondOfDay: number };
  plugins.splice(
    opening + 1,
    0,
    ...services,
    { module: hookBoard, config: board },
  );
  const phoneIndex = plugins.findIndex((p) => p.module.provides.includes(PHONE_V1));
  plugins.splice(
    Math.max(opening + services.length + 1, phoneIndex) + 1,
    0,
    { module: sceneSchedulePlugin(phoneIndex >= 0), config: { appointments, routines, graph: nav.locations, start: clock.secondOfDay } },
  );
  return withGm(declaredActionWorld({ ...story, plugins }, []), [PHONE_OPPORTUNITY, OFFERS]);
}
