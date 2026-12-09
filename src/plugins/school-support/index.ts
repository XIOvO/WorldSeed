import { DOMAIN_REGISTRY, domainRegistry, object, string, type Candidate, type Json, type PluginModule } from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { OPENING_V1, type OpeningV1 } from "../../sdk/services/opening.ts";
import type { PlayerCapabilityV1 } from "../../sdk/services/player-capability.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { NPC_NAVIGATION_V1, type NpcNavigationV1 } from "../../sdk/services/schedule.ts";
import { parseStoryTime, type StoryFactsV1 } from "../../sdk/services/story.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";

export const SCHOOL_SUPPORT_ACTIONS = "world.player-capability.school-support.v1";
export const SCHOOL_SUPPORT_FACTS = "world.story-facts.school-support.v1";
export const OPEN_SCHOOL_SUPPORT = "school-support.open";

export const schoolSupport: PluginModule = {
  id: "school-support", version: "1.0.0",
  inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, LOCATION_V1, OPENING_V1, NPC_NAVIGATION_V1, WORLD_CLOCK_V1],
  provides: [SCHOOL_SUPPORT_ACTIONS, SCHOOL_SUPPORT_FACTS],
  apply(ctx, config) {
    const row = object(config);
    const id = string(row.node), student = string(row.student), teacher = string(row.teacher);
    const scene = string(row.scene), office = string(row.office), observation = string(row.observation);
    const actorLocation = ctx.get(NPC_NAVIGATION_V1) as NpcNavigationV1;
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id) || student === teacher || scene === office ||
        !actorLocation.position(student) || !actorLocation.position(teacher) || !observation.trim() || observation.length > 52) {
      throw Error("school_support_config_invalid");
    }
    const deadline = parseStoryTime(string(row.deadline));
    const meetingOpens = parseStoryTime(string(row.meetingOpens));
    const location = ctx.get(LOCATION_V1) as LocationV1;
    const opening = ctx.get(OPENING_V1) as OpeningV1;
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const at = () => { const { date, time } = clock.view(); return `${date}T${time}`; };
    const beforeDeadline = () => parseStoryTime(at()) < deadline;
    const atScene = () => location.current() === scene && actorLocation.position(student) === scene;
    const atOffice = () => location.current() === office && actorLocation.position(teacher) === office;
    const actions = [
      { id: "school-support.ask", from: "noticed", type: "school-support.checked-in", label: "询问她是否愿意谈值日名单的事", available: atScene },
      { id: "school-support.report", from: "consulted", type: "school-support.report-accepted", label: "到办公室请老师核实情况", available: atOffice },
      { id: "school-support.accompany", from: "consulted", type: "school-support.accompanied", label: "陪她核对值日名单", available: atScene },
      { id: "school-support.meet", from: "reported", type: "school-support.meeting-held", label: "与老师核对已报告的情况", available: atOffice },
    ] as const;
    const available = (state: Json, action: typeof actions[number]) =>
      state === action.from && action.available() &&
      (action.id === "school-support.meet" ? parseStoryTime(at()) >= meetingOpens : beforeDeadline());
    const domain = domainRegistry(ctx).register({
      namespace: "school-support", initial: null,
      commands: Object.fromEntries(actions.map(action => [action.id, (state: Json, payload: Json) => {
        if (payload !== null || !available(state, action)) throw Error("school_support_unavailable");
        return [{ type: action.type, payload: { id, at: at(),
          ...(action.id === "school-support.report" ? { result: "teacher-accepted", teacher } : {}),
          ...(action.id === "school-support.accompany" ? { result: "private-support" } : {}),
        } }];
      }])),
      reducers: {
        "school-support.noticed": () => "noticed",
        "school-support.checked-in": () => "consulted",
        "school-support.report-accepted": () => "reported",
        "school-support.accompanied": () => "accompanied",
        "school-support.meeting-held": (_state, payload) => ({ meetingAt: object(payload).at }),
      },
    });
    ctx.effect(() => domain.dispose);
    const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(OPEN_SCHOOL_SUPPORT, (state, request, candidate): Candidate[] => {
      if (state !== null || !beforeDeadline() || !atScene() || !opening.current() || candidate !== null) {
        throw Error("school_support_unavailable");
      }
      const offer = object(request);
      if (offer.id !== id || offer.attempt !== 1) throw Error("school_support_offer_invalid");
      return [{ type: "school-support.noticed", payload: { id, at: at(), attempt: 1, observation,
        metadata: { location: scene, participants: [{ kind: "actor", actorId: student }, { kind: "player" }], audience: [student] },
      } }];
    });
    ctx.effect(() => dispose);
    ctx.provide(SCHOOL_SUPPORT_FACTS, {
      occurredAt(fact) {
        const state = domain.read();
        if (fact !== `${id}-meeting-held` || state === null || typeof state !== "object") return null;
        return string(object(state).meetingAt);
      },
    } satisfies StoryFactsV1);
    ctx.provide(SCHOOL_SUPPORT_ACTIONS, {
      namespaces: ["school-support"],
      describe() {
        const friend = opening.current()?.answers.relationship === "childhood-friend";
        const state = domain.read();
        return actions.filter(action => available(state, action)).map(action => ({
          id: action.id, description: action.id === "school-support.ask"
            ? observation + (friend ? "趁只有你们两人，问这位旧友是否需要帮忙" : action.label)
            : action.label,
          fields: [], speech: "forbid",
        }));
      },
      context() { return domain.read() === "noticed" && atScene() && beforeDeadline() ? { observation } : null; },
      validate(action) { return actions.some(rule => action.id === rule.id && available(domain.read(), rule)); },
      plan({ action }) {
        return { before: [], after: [{ step: { type: action.id, mode: "sync", payload: null }, candidate: null }],
          seconds: 0, minimumSeconds: 0, start: null };
      },
    } satisfies PlayerCapabilityV1);
  },
};
