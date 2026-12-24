import {
  DOMAIN_REGISTRY,
  domainRegistry,
  object,
  string,
  type PluginModule,
  type Json,
} from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { parseStoryTime } from "../../sdk/services/story.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../../sdk/services/story-rules.ts";
import { STORY_LIFECYCLE_V1, type StoryLifecycleV1 } from "../../sdk/services/story-lifecycle.ts";
import { UNIFIED_STORY_OFFER_READY } from "../../sdk/services/unified-story.ts";
import type { OpportunityProviderV1 } from "../../sdk/services/gm.ts";
import type { PlayerCapabilityV1 } from "../../sdk/services/player-capability.ts";
import { NPC_NAVIGATION_V1, type NpcNavigationV1 } from "../../sdk/services/schedule.ts";

export const READY = "world.story-condition.wsp.v1";
export const OFFERS = "world.opportunity.wsp.v1";
export const ACTIONS = "world.player-capability.wsp.v1";
export type Hook = {
  requester?: string;
  opens?: string;
  id: string;
  title: string;
  location: string;
  participants: string[];
  closes: string;
  priority: number;
  gates: { flag: string; equals: boolean }[];
  choices: { value: string; label: string }[];
  summaries?: Record<string, string>;
};

export const hookReadiness: PluginModule = {
  id: "wsp-readiness",
  version: "1.0.0",
  inject: [LOCATION_V1, NPC_NAVIGATION_V1, STORY_FLAGS_V1],
  provides: [READY],
  apply(ctx, config) {
    const player = ctx.get(LOCATION_V1) as LocationV1,
      npc = ctx.get(NPC_NAVIGATION_V1) as NpcNavigationV1;
    const flags = ctx.get(STORY_FLAGS_V1) as StoryFlagsV1;
    const hooks = new Map((config as Hook[]).map((h) => [h.id, h]));
    ctx.provide(READY, {
      continuation(id: string) {
        const h = hooks.get(id);
        return (
          !!h?.requester &&
          npc.position(h.requester) === player.current() &&
          h.gates.every(
            (g) => (flags.changes(g.flag).at(-1)?.value ?? flags.definition(g.flag)?.initial) === g.equals,
          )
        );
      },
      matches(id: string) {
        const h = hooks.get(id);
        return (
          !!h &&
          player.current() === h.location &&
          h.participants.every((actor) => npc.position(actor) === h.location) &&
          h.gates.every(
            (g) => (flags.changes(g.flag).at(-1)?.value ?? flags.definition(g.flag)?.initial) === g.equals,
          )
        );
      },
    });
  },
};

export const hookBoard: PluginModule = {
  id: "wsp-hooks",
  version: "1.0.0",
  inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, STORY_LIFECYCLE_V1, WORLD_CLOCK_V1, READY, LOCATION_V1, NPC_NAVIGATION_V1],
  provides: [OFFERS, ACTIONS],
  apply(ctx, config) {
    const hooks = new Map((config as Hook[]).map((h) => [h.id, h]));
    const player=ctx.get(LOCATION_V1) as LocationV1;
    const npc=ctx.get(NPC_NAVIGATION_V1) as NpcNavigationV1;
    const story = ctx.get(STORY_LIFECYCLE_V1) as StoryLifecycleV1;
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const ready = ctx.get(READY) as { matches(id: string): boolean; continuation?(id: string): boolean };
    function now() {
      const { date, time } = clock.view();
      return date + "T" + time;
    }
    function available(h: Hook) {
      const continuing =
        !!h.requester && typeof object(domain.read())[h.id] === "object" && ready.continuation?.(h.id);
      return (
        now() < h.closes &&
        (!!continuing || ready.matches(h.id)) &&
        (h.opens ? now() >= h.opens : story.status(h.id).phase === "active")
      );
    }
    function canOffer(id: string) {
      const h = hooks.get(id);
      return !!h && story.status(id).offered && now() < h.closes;
    }
    function choice(state: Json, id: string, result: string) {
      const h = hooks.get(id);
      return (
        h &&
        available(h) &&
        (object(state)[id] === "open" || typeof object(state)[id] === "object") &&
        h.choices.some((c) => c.value === result)
      );
    }
    const domain = domainRegistry(ctx).register({
      namespace: "wsp",
      initial: {},
      commands: {
        "wsp.observe": (_state,payload)=>{
          const p=object(payload), action=string(p.action), location=player.current();
          const audience:unknown=JSON.parse(string(p.audience));
          if(!action.trim() || action.length>240 || !Array.isArray(audience) || !audience.length ||
             audience.some(a=>typeof a!=="string" || npc.position(a)!==location)) throw Error("wsp_observation_invalid");
          return [{type:"wsp.observed",payload:{action,audience:[...new Set<string>(audience)],location,at:now()}}];
        },
        "wsp.react": (state,payload) => {
          const p=object(payload), id=string(p.id), actor=string(p.actor), text=string(p.text);
          const h=hooks.get(id), previous=object(state)[id];
          if(!h || !available(h) || !previous || typeof previous!=="object" ||
             npc.position(actor)!==player.current() || !h.participants.includes(actor) || !text.trim() || text.length>360) throw Error("wsp_reaction_invalid");
          const old=object(previous);
          const order=Number(old.order??1)+(p.advance==="yes"?1:0);
          const progress:Record<string,string>=p.closing==="yes"?{closing:"yes"}:{};
          const to=p.to;
          if(to!==undefined && (typeof to!=="string" || to===actor || (to!=="玩家" && npc.position(to)!==player.current())))
            throw Error("wsp_addressee_invalid");
          return [{type:"wsp.reacted",payload:{id,actor,text,...progress,...(to?{to}:{}),at:now(),order,...(p.finished==="yes"?{finished:true}:{})}}];
        },
        "wsp.introduce": (state, payload) => {
          const p = object(payload),
            id = string(p.id),
            actor = string(p.actor),
            text = string(p.text);
          const h = hooks.get(id);
          if (
            !h ||
            !available(h) ||
            (h.opens ? Object.hasOwn(object(state), id) : object(state)[id] !== "open") ||
            !h.participants.includes(actor) ||
            !text.trim() ||
            text.length > 360
          )
            throw Error("wsp_intro_invalid");
          const first = Number(p.first ?? 0);
          if (!Number.isSafeInteger(first) || first < 0) throw Error("wsp_intro_invalid");
          return [{ type: "wsp.introduced", payload: { id, actor, text, first, at: now(), ...(p.stage==="start"||p.stage==="join"?{stage:p.stage}:{}) } }];
        },
        "wsp.respond":(state,payload)=>{
          const {id,answer}=object(payload);
          const h=hooks.get(string(id)), prior=object(state)[string(id)];
          if(!h || !available(h) || !prior || typeof prior!=="object" ||
            object(prior).answer || (answer!=="accept" && answer!=="decline") ||
            (object(prior).stage!=="join" && !(object(prior).stage==="start" && answer==="decline")))
            throw Error("wsp_response_unavailable");
          return [{type:"wsp.responded",payload:{id,answer,at:now()}}];
        },
        "wsp.choose": (state, payload) => {
          const { id, result } = object(payload);
          if (!choice(state, string(id), string(result))) throw Error("wsp_choice_unavailable");
          const h = hooks.get(string(id))!;
          const chosen = { id, result, at: now() };
          if (!h.summaries) return [{ type: "wsp.chosen", payload: chosen }];
          return [
            {
              type: "wsp.chosen",
              payload: {
                ...chosen,
                title: h.title,
                summary: string(h.summaries[string(result)]),
                metadata: {
                  location: h.location,
                  audience: h.participants,
                  participants: [
                    { kind: "player" },
                    ...h.participants.map((actorId) => ({ kind: "actor", actorId })),
                  ],
                },
              },
            },
          ];
        },
      },
      reducers: {
        "wsp.responded":(state,payload)=>{
          const p=object(payload),id=string(p.id);
          return {...object(state),[id]:{...object(object(state)[id]),answer:p.answer}};
        },
        "wsp.observed": state=>state,
        "wsp.reacted": (state,payload)=>{
          const p=object(payload), id=string(p.id), intro=object(object(state)[id]);
          const recent=Array.isArray(intro.recent)?intro.recent:[];
          return {...object(state),[id]:{...intro,...(p.closing==="yes"?{closed:true}:{}),order:p.order??1,finished:p.finished===true||intro.finished===true,recent:[...recent,{actor:p.actor,text:p.text}].slice(-6)}};
        },
        "wsp.introduced": (state, payload) => ({ ...object(state), [string(object(payload).id)]: payload }),
        "wsp.waited": (state) => state,
        "wsp.presented": (state, payload) => ({ ...object(state), [string(object(payload).id)]: "open" }),
        "wsp.chosen": (state, payload) => ({ ...object(state), [string(object(payload).id)]: "closed" }),
      },
    });
    ctx.effect(() => domain.dispose);
    const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(
      "wsp.present",
      (state, request, candidate) => {
        const id = string(object(request).id),
          attempt = object(request).attempt;
        if (
          candidate !== id ||
          Object.hasOwn(object(state), id) ||
          !canOffer(id) ||
          attempt !== story.status(id).attempt
        )
          throw Error("wsp_offer_unavailable");
        if (!ready.matches(id)) return [{ type: "wsp.waited", payload: { id, attempt, at: now() } }];
        return [{ type: "wsp.presented", payload: { id, attempt, at: now(), title: hooks.get(id)!.title } }];
      },
    );
    ctx.effect(() => dispose);
    ctx.provide(OFFERS, {
      eventTypes: [UNIFIED_STORY_OFFER_READY],
      command: "wsp.present",
      collect({ event, now: second }) {
        const id = string(object(event.payload).id),
          h = hooks.get(id);
        if (!h || !canOffer(id)) return [];
        return [
          {
            id: id + ":" + event.sequence,
            opens: second,
            expires: second + (parseStoryTime(h.closes) - parseStoryTime(now())) / 1000,
            priority: h.priority + 1,
            scope: "foreground",
            payload: { id, attempt: story.status(id).attempt },
          },
        ];
      },
      async decide(op) {
        const id = string(object(op.payload).id);
        return canOffer(id) ? { kind: "complete", candidate: id } : { kind: "decline" };
      },
    } satisfies OpportunityProviderV1);
    ctx.provide(ACTIONS, {
      namespaces: ["wsp"],
      context() {
        const rows = [...hooks.values()].filter(available);
        const current = rows.filter((h) => h.opens).sort((a, b) => b.opens!.localeCompare(a.opens!))[0];
        return rows
          .filter((h) => !h.opens || h === current)
          .map((h) => {
            const value = object(domain.read())[h.id];
            return { id: h.id, intro: typeof value === "object" ? value : null };
          });
      },
      describe() {
        const options = [...hooks.values()]
          .filter(available)
          .flatMap((h) =>
            h.choices.map((c) => ({ value: h.id + ":" + c.value, label: h.title + " · " + c.label })),
          );
        return options.length
          ? [
              {
                id: "wsp.choose",
                description: "选择当前剧情行动",
                speech: "forbid",
                fields: [{ name: "choice", kind: "choice", description: "选择行动", options }],
              },
            ]
          : [];
      },
      validate(action) {
        if (typeof action.args.choice !== "string") return false;
        const [id, result] = action.args.choice.split(":");
        return action.id === "wsp.choose" && !!choice(domain.read(), id, result);
      },
      plan({ action }) {
        const [id, result] = action.args.choice.split(":");
        return {
          before: [],
          after: [{ step: { type: "wsp.choose", mode: "sync", payload: { id, result } }, candidate: null }],
          seconds: 0,
          minimumSeconds: 0,
          start: null,
        };
      },
    } satisfies PlayerCapabilityV1);
  },
};
