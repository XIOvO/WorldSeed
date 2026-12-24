import { OPENING_V1, type OpeningV1 } from "../../sdk/services/opening.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../../sdk/services/story-rules.ts";
import { UNIFIED_STORY_V1, type UnifiedStoryV1 } from "../../sdk/services/unified-story.ts";
import {
  DOMAIN_REGISTRY,
  domainRegistry,
  object,
  string,
  type Json,
  type PluginModule,
} from "../../sdk/index.ts";
import {
  NPC_NAVIGATION_V1,
  WORLD_SCHEDULE_V1,
  type NpcTrip,
  type NpcNavigationV1,
  type ScheduleMilestone,
  type WorldScheduleV1,
} from "../../sdk/services/schedule.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { PHONE_V1, type PhoneV1 } from "../../sdk/services/phone.ts";

const second = (n: Json | undefined) => {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw Error("schedule_second_invalid");
  return n;
};

export const worldSchedule: PluginModule = {
  id: "world-schedule",
  version: "1.0.0",
  inject: [DOMAIN_REGISTRY, WORLD_CLOCK_V1, NPC_NAVIGATION_V1],
  provides: [WORLD_SCHEDULE_V1],
  apply(ctx, config) {
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const navigation = ctx.get(NPC_NAVIGATION_V1) as NpcNavigationV1;
    const { notices, trips } = object(config);
    if (!Array.isArray(notices) || !Array.isArray(trips) || notices.length + trips.length > 128)
      throw Error("schedule_config_invalid");
    const milestones: ScheduleMilestone[] = [];
    for (const raw of notices) {
      const { id, at, title } = object(raw);
      milestones.push({ id: `notice:${string(id)}`, at: second(at), kind: "notice", title: string(title) });
    }
    for (const raw of trips) {
      const data = object(raw);
      const id = string(data.id),
        actor = string(data.actor),
        from = string(data.from),
        to = string(data.to),
        start = second(data.at);
      const end = start + navigation.duration(from, to),
        trip = { id, actor, from, to, start, end };
      if (navigation.position(actor) === null || !Number.isSafeInteger(end))
        throw Error("schedule_trip_invalid");
      milestones.push(
        { id: `departure:${id}`, at: start, kind: "departure", trip },
        { id: `arrival:${id}`, at: end, kind: "arrival", trip },
      );
    }
    if (
      new Set(milestones.map((m) => m.id)).size !== milestones.length ||
      milestones.some((m) => m.id.length > 100)
    )
      throw Error("schedule_id_invalid");
    const order = { arrival: 0, departure: 1, notice: 2 };
    milestones.sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind] || (a.id < b.id ? -1 : 1));

    function due(state: Json) {
      const milestone = milestones[second(state)];
      return milestone && clock.view().second >= milestone.at ? milestone : null;
    }
    const domain = domainRegistry(ctx).register({
      namespace: "schedule",
      initial: 0,
      commands: {
        "schedule.consume": (state, payload) => {
          const milestone = due(state);
          if (!milestone || milestone.id !== object(payload).id) throw Error("schedule_not_due");
          if (milestone.kind === "notice")
            return [
              {
                type: "schedule.opened",
                payload: { id: milestone.id, title: milestone.title, at: milestone.at },
              },
            ];
          return [{ type: "schedule.trip-processed", payload: { id: milestone.id, at: milestone.at } }];
        },
      },
      reducers: { "schedule.opened": (s) => second(s) + 1, "schedule.trip-processed": (s) => second(s) + 1 },
    });
    ctx.effect(() => domain.dispose);
    ctx.provide(WORLD_SCHEDULE_V1, { nextDue: () => due(domain.read()) } satisfies WorldScheduleV1);
  },
};

type Appointment = {
  event?: string;
  at: string;
  place: string;
  actors: string[];
  until?: string;
  id?: string;
  gates?: { flag: string; equals: boolean }[];
  after?: { id: string; key: string }[];
};
export type RoutineSpec = {
  actor: string;
  calendar: "school" | "weekend" | "any";
  time: string;
  place: string;
};
type RoutingState = {
  seen: Record<string, boolean>;
  sequence: number;
  active: Record<string, NpcTrip>;
  last: Record<string, number>;
};

// Calendar appointments are absolute. Travel receipts use seconds relative to this save's opening day.
export function sceneSchedulePlugin(withPhone = false): PluginModule {
  return {
  id: worldSchedule.id,
  version: "2.0.0",
  inject: [...worldSchedule.inject, OPENING_V1, STORY_FLAGS_V1, UNIFIED_STORY_V1, ...(withPhone ? [PHONE_V1] : [])],
  provides: [WORLD_SCHEDULE_V1],
  apply(ctx, config) {
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const opening = ctx.get(OPENING_V1) as OpeningV1;
    const navigation = ctx.get(NPC_NAVIGATION_V1) as NpcNavigationV1;
    const flags = ctx.get(STORY_FLAGS_V1) as StoryFlagsV1;
    const story = ctx.get(UNIFIED_STORY_V1) as UnifiedStoryV1;
    const phone = withPhone ? ctx.get(PHONE_V1) as PhoneV1 : null;
    const { appointments, routines = [], graph, start } = config as {
      appointments: Appointment[];
      routines?: RoutineSpec[];
      graph: Record<string, string[]>;
      start: number;
    };
    const paths = new Map<string, { next: string; duration: number } | null>();
    function path(from: string, to: string) {
      const key = JSON.stringify([from, to]);
      if (!paths.has(key)) {
        const queue = new Map([[from, { next: "", duration: 0 }]]);
        for (const [p, r] of queue) {
          if (p === to) break;
          for (const n of graph[p] ?? [])
            if (!queue.has(n))
              queue.set(n, { next: r.next || n, duration: r.duration + navigation.duration(p, n) });
        }
        paths.set(key, queue.get(to) ?? null);
      }
      return paths.get(key);
    }
    function blocked(a: Appointment) {
      return a.gates?.some(
        (g) => (flags.changes(g.flag).at(-1)?.value ?? flags.definition(g.flag)?.initial) !== g.equals,
      );
    }
    function due(state: RoutingState): ScheduleMilestone | null {
      if (!opening.current()) return null;
      const { second, date, day, weekday } = clock.view();
      const epoch = Date.parse(date + "T00:00:00Z") / 1000 - (day - 1) * 86400;
      const relative = (t: string) => Date.parse(t + "Z") / 1000 - epoch;
      for (const trip of Object.values(state.active))
        if (trip.end <= second) return { id: "arrival:" + trip.id, at: trip.end, kind: "arrival", trip };
      // Only record the meeting, never infer the authored outcome from attendance.
      for (const a of appointments) {
        if (!a.event || state.seen[a.event] || blocked(a)) continue;
        const at = relative(a.at);
        if (
          at < start ||
          at > second ||
          second - at >= 1800 ||
          !a.actors.every((actor) => navigation.position(actor) === a.place)
        )
          continue;
        return { id: "notice:" + a.event, kind: "notice", at: second, title: a.place };
      }
      const targets = new Map<string, { place: string; at: number; begin: number }>();
      for (const a of appointments) {
        const at = relative(a.at);
        if (
          blocked(a) ||
          !Number.isFinite(at) ||
          at > second + 86400 ||
          (!a.until && (at < start || second - at >= 1800)) ||
          (a.until && relative(a.until) <= second)
        )
          continue;
        if (a.id) {
          const s = story.status(a.id);
          if (
            s.outcome ||
            s.phase === "active" ||
            s.phase === "expired" ||
            a.after?.some((p) => story.status(p.id).outcome?.key !== p.key)
          )
            continue;
        }
        for (const actor of a.actors) {
          if (Object.hasOwn(state.active, actor)) continue;
          const from = navigation.position(actor);
          if (!from || !Object.hasOwn(graph, from)) continue;
          const route = path(from, a.place);
          if (!route) continue;
          const begin = Math.max(start, at - route.duration, state.last[actor] ?? 0);
          if (begin > second || at <= (targets.get(actor)?.at ?? -Infinity)) continue;
          targets.set(actor, { place: a.place, at, begin });
        }
      }
      // Personal phone date plans take priority over routines (below authored story events).
      if (phone) {
        for (const p of phone.calendar(date).personal) {
          if (p.dismissed) continue;
          let actor = p.actor, place = p.place;
          if (!actor || !place) {
            const sep = p.title.indexOf(" · ");
            if (sep <= 0) continue;
            actor = p.title.slice(0, sep);
            place = p.title.slice(sep + 3);
          }
          if (targets.has(actor) || Object.hasOwn(state.active, actor) || !Object.hasOwn(graph, place)) continue;
          const from = navigation.position(actor);
          if (!from || !Object.hasOwn(graph, from)) continue;
          const at = relative(p.date + "T" + p.time + ":00");
          if (!Number.isFinite(at) || at < start || at > second + 3600 || second - at >= 1800) continue;
          const route = path(from, place);
          if (!route) continue;
          const begin = Math.max(start, at - route.duration, state.last[actor] ?? 0);
          if (begin > second) continue;
          targets.set(actor, { place, at, begin });
        }
      }
      // Daily routines fill in non-story hours without overriding authored story appointments.
      if (routines.length) {
        const isWeekend = weekday === 0 || weekday === 6;
        const todayKind = isWeekend ? "weekend" : "school";
        const routineBest = new Map<string, { place: string; at: number; begin: number }>();
        for (const r of routines) {
          if (r.calendar !== "any" && r.calendar !== todayKind) continue;
          if (targets.has(r.actor) || Object.hasOwn(state.active, r.actor)) continue;
          const from = navigation.position(r.actor);
          if (!from || !Object.hasOwn(graph, from)) continue;
          const at = relative(date + "T" + r.time + ":00");
          if (!Number.isFinite(at) || at < start || at > second + 3600) continue;
          const route = path(from, r.place);
          if (!route) continue;
          const begin = Math.max(start, at - route.duration, state.last[r.actor] ?? 0);
          if (begin > second || at <= (routineBest.get(r.actor)?.at ?? -Infinity)) continue;
          routineBest.set(r.actor, { place: r.place, at, begin });
        }
        for (const [actor, entry] of routineBest) {
          targets.set(actor, entry);
        }
      }
      for (const [actor, { place, begin }] of targets) {
        const from = navigation.position(actor)!;
        if (from === place) continue;
        const to = path(from, place)!.next;
        const id = "scene-" + state.sequence;
        const trip = { id, actor, from, to, start: begin, end: begin + navigation.duration(from, to) };
        return { id: "departure:" + id, kind: "departure", at: begin, trip };
      }
      return null;
    }
    const domain = domainRegistry(ctx).register({
      namespace: "schedule",
      initial: { sequence: 0, active: {}, last: {}, seen: {} },
      commands: {
        "schedule.consume": (s, p) => {
          const m = due(s as unknown as RoutingState);
          if (!m || m.id !== object(p).id) throw Error("schedule_not_due");
          if (m.kind === "notice")
            return [{ type: "schedule.opened", payload: { id: m.id, at: m.at, title: m.title } }];
          return [
            {
              type: "schedule.trip-processed",
              payload: { id: m.id, at: m.at, kind: m.kind, trip: { ...m.trip } },
            },
          ];
        },
      },
      reducers: {
        "schedule.opened": (s, p) => ({
          ...object(s),
          seen: { ...object(object(s).seen), [string(object(p).id).slice(7)]: true },
        }),
        "schedule.trip-processed": (s, p) => {
          const state = s as unknown as RoutingState;
          const { kind, trip } = p as unknown as { kind: string; trip: RoutingState["active"][string] };
          const active = { ...state.active },
            last = { ...state.last };
          if (kind === "departure") active[trip.actor] = trip;
          else {
            delete active[trip.actor];
            last[trip.actor] = trip.end;
          }
          return { sequence: state.sequence + 1, active, last, seen: state.seen } as unknown as Json;
        },
      },
    });
    ctx.effect(() => domain.dispose);
    ctx.provide(WORLD_SCHEDULE_V1, {
      nextDue: () => due(domain.read() as unknown as RoutingState),
    } satisfies WorldScheduleV1);
  },
  };
}

export const sceneSchedule: PluginModule = sceneSchedulePlugin(false);
