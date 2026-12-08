import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import { NPC_NAVIGATION_V1, WORLD_SCHEDULE_V1, type NpcNavigationV1, type ScheduleMilestone, type WorldScheduleV1 } from "../../sdk/services/schedule.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";

const second = (n: Json | undefined) => {
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw Error("schedule_second_invalid");
  return n;
};

export const worldSchedule: PluginModule = {
  id: "world-schedule", version: "1.0.0",
  inject: [DOMAIN_REGISTRY, WORLD_CLOCK_V1, NPC_NAVIGATION_V1], provides: [WORLD_SCHEDULE_V1],
  apply(ctx, config) {
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const navigation = ctx.get(NPC_NAVIGATION_V1) as NpcNavigationV1;
    const { notices, trips } = object(config);
    if (!Array.isArray(notices) || !Array.isArray(trips) || notices.length + trips.length > 128) throw Error("schedule_config_invalid");
    const milestones: ScheduleMilestone[] = [];
    for (const raw of notices) {
      const { id, at, title } = object(raw);
      milestones.push({ id: `notice:${string(id)}`, at: second(at), kind: "notice", title: string(title) });
    }
    for (const raw of trips) {
      const data = object(raw);
      const id = string(data.id), actor = string(data.actor), from = string(data.from), to = string(data.to), start = second(data.at);
      const end = start + navigation.duration(from, to), trip = { id, actor, from, to, start, end };
      if (navigation.position(actor) === null || !Number.isSafeInteger(end)) throw Error("schedule_trip_invalid");
      milestones.push({ id: `departure:${id}`, at: start, kind: "departure", trip }, { id: `arrival:${id}`, at: end, kind: "arrival", trip });
    }
    if (new Set(milestones.map(m => m.id)).size !== milestones.length || milestones.some(m => m.id.length > 100)) throw Error("schedule_id_invalid");
    const order = { arrival: 0, departure: 1, notice: 2 };
    milestones.sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind] || (a.id < b.id ? -1 : 1));

    function due(state: Json) {
      const milestone = milestones[second(state)];
      return milestone && clock.view().second >= milestone.at ? milestone : null;
    }
    const domain = domainRegistry(ctx).register({ namespace: "schedule", initial: 0, commands: {
      "schedule.consume": (state, payload) => {
        const milestone = due(state);
        if (!milestone || milestone.id !== object(payload).id) throw Error("schedule_not_due");
        if (milestone.kind === "notice") return [{ type: "schedule.opened", payload: { id: milestone.id, title: milestone.title, at: milestone.at } }];
        return [{ type: "schedule.trip-processed", payload: { id: milestone.id, at: milestone.at } }];
      },
    }, reducers: { "schedule.opened": s => second(s) + 1, "schedule.trip-processed": s => second(s) + 1 } });
    ctx.effect(() => domain.dispose);
    ctx.provide(WORLD_SCHEDULE_V1, { nextDue: () => due(domain.read()) } satisfies WorldScheduleV1);
  },
};
