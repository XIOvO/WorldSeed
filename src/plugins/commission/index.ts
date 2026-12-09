import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import {
  COMMISSION_ACTIONS_V1, COMMISSION_BOARD_V1, COMMISSION_BRIEF_V1, COMMISSION_FACTS_V1, COMMISSION_RESOLVE,
  type CommissionBoardV1, type CommissionBriefV1,
} from "../../sdk/services/commission.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import type { PlayerCapabilityDescriptor, PlayerCapabilityV1 } from "../../sdk/services/player-capability.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { NPC_NAVIGATION_V1, type NpcNavigationV1 } from "../../sdk/services/schedule.ts";
import { parseStoryTime, type StoryFactsV1 } from "../../sdk/services/story.ts";
import { COMMISSION_READY_V1 } from "../../sdk/services/story-lifecycle.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";

const interactions = [
  { id: "commission.inspect", before: "received", event: "commission.discovered", after: "seen", label: "查看委托板" },
  { id: "commission.accept", before: "seen", event: "commission.accepted", after: "accepted", label: "接取委托" },
  { id: "commission.prepare", before: "accepted", event: "commission.prepared", after: "prepared", label: "准备委托成果" },
  { id: "commission.submit", before: "prepared", event: "commission.completed", after: "completed", label: "提交委托成果" },
] as const;

const modes = [
  { value: "paper", label: "整理纸质报名表", result: "paper-form-completed" },
  { value: "online", label: "改用在线表单", result: "online-form-adopted" },
] as const;

function createCommission(lifecycle: boolean): PluginModule {
  return {
  id: "commission", version: lifecycle ? "1.1.0" : "1.0.0",
  inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, LOCATION_V1, NPC_NAVIGATION_V1, WORLD_CLOCK_V1],
  provides: [COMMISSION_BOARD_V1, COMMISSION_BRIEF_V1, COMMISSION_ACTIONS_V1, COMMISSION_FACTS_V1, ...(lifecycle ? [COMMISSION_READY_V1] : [])],
  apply(ctx, config) {
    const settings = object(config);
    const id = string(settings.id), title = string(settings.title), board = string(settings.board);
    const work = string(settings.work), requester = string(settings.requester), member = string(settings.member);
    const profile = string(settings.profile), motive = string(settings.motive);
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id) || requester === member || profile.length > 4000 || motive.length > 600) throw Error("commission_config_invalid");
    const map = ctx.get(LOCATION_V1) as LocationV1;
    const actors = ctx.get(NPC_NAVIGATION_V1) as NpcNavigationV1;
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    function now() { const { date, time } = clock.view(); return `${date}T${time}`; }
    const closes = lifecycle ? parseStoryTime(string(settings.closes)) : Infinity;
    const canMeet = () => actors.position(requester) === board && actors.position(member) === board;
    const available = (state: Json, rule: typeof interactions[number]) =>
      state !== null && object(state).stage === rule.before && map.current() === (rule.before === "accepted" ? work : board) &&
      (!lifecycle || parseStoryTime(now()) < closes);

    const domain = domainRegistry(ctx).register({
      namespace: "commission", initial: null,
      commands: {
        ...Object.fromEntries(interactions.map(rule => [rule.id, (state: Json, payload: Json) => {
          if (!available(state, rule)) throw Error("commission_action_unavailable");
          if (lifecycle && rule.after === "prepared") {
            const mode = modes.find(mode => mode.value === payload);
            if (!mode) throw Error("commission_action_unavailable");
            return [{ type: rule.event, payload: { id, at: now(), mode: mode.value } }];
          }
          if (payload !== null) throw Error("commission_action_unavailable");
          const result = lifecycle && rule.after === "completed" ? modes.find(mode => mode.value === object(state).mode)?.result : undefined;
          if (lifecycle && rule.after === "completed" && !result) throw Error("commission_action_unavailable");
          return [{ type: rule.event, payload: { id, at: now(), ...(result ? { result } : {}) } }];
        }])),
        ...(lifecycle ? {
          "commission.settle-externally": (state: Json, payload: Json) => {
            if (payload !== null || state !== null) throw Error("commission_action_unavailable");
            return [{ type: "commission.fulfilled-elsewhere", payload: { id, at: now(), result: "already-completed" } }];
          },
        } : {}),
      },
      reducers: {
        "commission.received": (_state, payload) => ({ stage: "received", receivedAt: object(payload).at, request: object(payload).request }),
        "commission.declined": (_state, payload) => ({ stage: "declined", declinedAt: object(payload).at }),
        ...Object.fromEntries(interactions.map(rule => [rule.event, (state: Json, payload: Json) => ({
          ...object(state), stage: rule.after,
          ...(lifecycle && rule.after === "prepared" ? { mode: object(payload).mode } : {}),
          ...(rule.after === "completed" ? { completedAt: object(payload).at } : {}),
        })])),
        ...(lifecycle ? {
          "commission.deferred": (state: Json) => state,
          "commission.offer-waited": (state: Json) => state,
          "commission.fulfilled-elsewhere": () => ({ stage: "elsewhere" }),
        } : {}),
      },
    });
    ctx.effect(() => domain.dispose);
    const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(COMMISSION_RESOLVE, (state, request, candidate) => {
      const parameters = object(request), at = now();
      if (state !== null || parameters.id !== id) throw Error("commission_offer_unavailable");
      const { outcome, text } = object(candidate);
      const attempt = parameters.attempt;
      const offer = { id, at, ...(lifecycle ? { attempt } : {}) };
      if (lifecycle) {
        const deadline = parseStoryTime(string(parameters.deadline));
        const point = parseStoryTime(at);
        if (deadline !== closes || typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1 || point >= deadline) throw Error("commission_offer_unavailable");
        if (outcome === "wait" && !canMeet()) return [{ type: "commission.offer-waited", payload: offer }];
        if (outcome === "defer" && canMeet()) {
          const retryAt = string(parameters.retryAt), retry = parseStoryTime(retryAt);
          if (retry <= point || retry >= deadline || typeof text !== "string" || !text.trim() || text.length > 400) throw Error("commission_offer_invalid");
          return [{ type: "commission.deferred", payload: { ...offer, retryAt } }];
        }
      }
      if (!canMeet()) throw Error("commission_offer_unavailable");
      if ((outcome !== "propose" && outcome !== "decline") || typeof text !== "string" || !text.trim() || text.length > 400) throw Error("commission_offer_invalid");
      if (outcome === "decline") return [{ type: "commission.declined", payload: { ...offer, requester, ...(lifecycle ? { result: "request-withdrawn" } : {}) } }];
      return [{ type: "commission.received", payload: {
        ...offer, title, requester, member, request: text,
        metadata: { location: board, participants: [{ kind: "actor", actorId: requester }, { kind: "actor", actorId: member }], audience: [requester, member] },
      } }];
    });
    ctx.effect(() => dispose);
    const boardView: CommissionBoardV1 = {
      known() {
        const state = domain.read();
        if (state === null) return null;
        const { stage, receivedAt, request } = object(state);
        if (stage !== "seen" && stage !== "accepted" && stage !== "prepared" && stage !== "completed") return null;
        return { id, title, request: string(request), receivedAt: string(receivedAt), stage };
      },
    };
    ctx.provide(COMMISSION_BOARD_V1, boardView);
    ctx.provide(COMMISSION_BRIEF_V1, { id, title, board, requester, member, profile, motive, canMeet } satisfies CommissionBriefV1);
    if (lifecycle) ctx.provide(COMMISSION_READY_V1, { matches: (key: string) => key === id && domain.read() === null && canMeet() });
    ctx.provide(COMMISSION_FACTS_V1, {
      occurredAt(fact) {
        const state = domain.read();
        if (state === null) return null;
        const row = object(state);
        const time = fact === id ? row.completedAt : fact === `${id}-received` ? row.receivedAt
          : fact === `${id}-declined` ? row.declinedAt : undefined;
        return typeof time === "string" ? time : null;
      },
    } satisfies StoryFactsV1);
    ctx.provide(COMMISSION_ACTIONS_V1, {
      namespaces: ["commission"],
      describe(): PlayerCapabilityDescriptor[] {
        const state = domain.read();
        return interactions.filter(rule => available(state, rule)).map(rule => ({ id: rule.id, description: rule.label, speech: "forbid",
          fields: lifecycle && rule.after === "prepared" ? [{ name: "mode", kind: "choice", description: "选择交付形式", options: modes }] : [],
        }));
      },
      context() { return { commission: boardView.known() }; },
      validate(action) { return interactions.some(rule => rule.id === action.id && available(domain.read(), rule)); },
      plan({ action }) {
        if (!interactions.some(rule => rule.id === action.id)) throw Error("commission_action_unavailable");
        const payload = lifecycle && action.id === "commission.prepare" ? action.args.mode : null;
        return { before: [], after: [{ step: { type: action.id, mode: "sync", payload }, candidate: null }], seconds: 0, minimumSeconds: 0, start: null };
      },
    } satisfies PlayerCapabilityV1);
  },
  };
}

export const commission = createCommission(false);
export const lifecycleCommission = createCommission(true);
