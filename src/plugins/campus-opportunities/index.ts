import type { Context } from "@deepseek-ai/cordis";
import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../../sdk/services/dialogue.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { ACTIVITY_CLOCK_V1, type ActivityClockV1 } from "../../sdk/services/activity-clock.ts";
import { DECISION_V1, validateChoice, type DecisionV1 } from "../../sdk/services/turn.ts";
import type { Opportunity, OpportunityProviderV1, OpportunityTrigger } from "../../sdk/services/gm.ts";

export const ENCOUNTER = "world.opportunity.encounter.v1";
export const COMMISSION = "world.opportunity.commission.v1";
export const CONTACT = "world.opportunity.contact.v1";
export const CAMPUS_INBOX = "world.campus-inbox.v1";
const dayLength = 86400;
const clockEvents = ["clock.advanced", "clock.day-ended"];
const common = [DOMAIN_REGISTRY, PREPARED_REGISTRY, ACTIVITY_CLOCK_V1];

function dailyWindow(config: Json) {
  const { opens, expires } = object(config);
  if (typeof opens !== "number" || typeof expires !== "number" || !Number.isSafeInteger(opens) || !Number.isSafeInteger(expires)
    || opens < 0 || expires > dayLength || expires <= opens) throw Error("campus_window_invalid");
  return { opens, expires };
}

function opportunity(id: string, day: number, window: ReturnType<typeof dailyWindow>, scope: Opportunity["scope"], payload: Json): Opportunity {
  return { id: `${id}:${day}`, opens: day * dayLength + window.opens, expires: day * dayLength + window.expires, scope, priority: 10, payload };
}

function triggeredWindow(signal: OpportunityTrigger, window: ReturnType<typeof dailyWindow>) {
  // An event within the window can be handled at the current clock reading. A
  // jump beyond the window leaves it expired, including on midnight replay.
  const day = Math.floor(signal.to / dayLength);
  if (day > Math.floor(signal.from / dayLength)) return undefined;
  const base = day * dayLength;
  return signal.to >= base + window.opens && signal.from < base + window.expires ? day : undefined;
}

function registerFact(ctx: Context, namespace: string, type: string, project: (request: Json, candidate: Json) => Json) {
  const domain = domainRegistry(ctx).register({ namespace, initial: [], commands: {}, reducers: {
    [type]: (state, event) => [...state as Json[], event],
  } });
  ctx.effect(() => domain.dispose);
  const prepared = ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
  const command = `${namespace}.resolve`;
  ctx.effect(() => prepared.register(command, (_state, request, candidate) => [{ type, payload: project(request, candidate) }]));
  return { command, read: () => domain.read() as Json[] };
}

export const campusEncounter: PluginModule = {
  id: "campus-encounter", version: "1.0.0", inject: [...common, DIALOGUE_V1, LOCATION_V1], provides: [ENCOUNTER], apply(ctx, config) {
    const window = dailyWindow(config), location = string(object(config).location), actor = string(object(config).actor);
    const dialogue = ctx.get(DIALOGUE_V1) as DialogueV1;
    const map = ctx.get(LOCATION_V1) as LocationV1;
    const available = () => map.current() === location && dialogue.available().includes(actor);
    const fact = registerFact(ctx, "encounter", "encounter.met", (_request, candidate): Json => {
      if (candidate !== null || !available()) throw Error("campus_encounter_unavailable");
      return { actor, metadata: { location, participants: [{ kind: "player" }, { kind: "actor", actorId: actor }], audience: [actor] } };
    });
    ctx.provide(ENCOUNTER, {
      command: fact.command, eventTypes: ["move.arrived"],
      collect(trigger) {
        if (object(trigger.event.payload).to !== location || !available()) return [];
        return [opportunity("arrival", Math.floor(trigger.to / dayLength), window, "foreground", null)];
      },
      async decide() { return available() ? { kind: "complete", candidate: null } : { kind: "decline" }; },
    } satisfies OpportunityProviderV1);
  },
};

export const campusCommission: PluginModule = {
  id: "campus-commission", version: "1.0.0", inject: common, provides: [COMMISSION], apply(ctx, config) {
    const settings = object(config), window = dailyWindow(config);
    const location = string(settings.location), requester = string(settings.requester), member = string(settings.member);
    if (requester === member) throw Error("campus_commission_participants_invalid");
    const title = string(settings.title);
    const fact = registerFact(ctx, "commission", "commission.received", (_request, candidate) => {
      if (candidate !== null) throw Error("campus_commission_invalid");
      return { title, metadata: { location, participants: [{ kind: "actor", actorId: requester }, { kind: "actor", actorId: member }], audience: [requester, member] } };
    });
    ctx.provide(COMMISSION, {
      command: fact.command, eventTypes: clockEvents,
      collect(trigger) {
        const day = triggeredWindow(trigger, window);
        if (day !== 0 || fact.read().length) return [];
        return [opportunity("club-request", day, window, "background", null)];
      },
      async decide() { return fact.read().length ? { kind: "decline" } : { kind: "complete", candidate: null }; },
    } satisfies OpportunityProviderV1);
  },
};

const send = { id: "message.send.v1", description: "Send the player an optional private message.", fields: [{ name: "text", description: "Message content", maxLength: 600 }] };
const decline = { id: "message.decline.v1", description: "Choose to send nothing this evening.", fields: [] };

export const campusContact: PluginModule = {
  id: "campus-contact", version: "1.0.0", inject: [...common, LOCATION_V1, DECISION_V1], provides: [CONTACT, CAMPUS_INBOX], apply(ctx, config) {
    const settings = object(config), window = dailyWindow(config);
    const actor = string(settings.actor), home = string(settings.home), profile = string(settings.profile), reason = string(settings.reason);
    if (settings.hasContact !== true && settings.hasContact !== false) throw Error("campus_contact_config_invalid");
    const map = ctx.get(LOCATION_V1) as LocationV1;
    const clock = ctx.get(ACTIVITY_CLOCK_V1) as ActivityClockV1;
    const agent = ctx.get(DECISION_V1) as DecisionV1;
    const available = () => settings.hasContact === true && map.current() === home && clock.view().activity === null;
    const fact = registerFact(ctx, "message", "message.sent", (_request, candidate): Json => {
      const { text } = object(candidate);
      if (!available() || typeof text !== "string" || !text.trim() || text.length > 600) throw Error("campus_message_invalid");
      return { from: actor, to: "player", text, metadata: { location: null, participants: [{ kind: "actor", actorId: actor }, { kind: "player" }], audience: [actor] } };
    });
    ctx.provide(CAMPUS_INBOX, { read: fact.read });
    ctx.provide(CONTACT, {
      command: fact.command, eventTypes: [...clockEvents, "move.arrived"],
      collect(trigger) {
        if (!available()) return [];
        const day = Math.floor(trigger.to / dayLength);
        const time = trigger.to % dayLength;
        if (time < window.opens || time >= window.expires) return [];
        return [opportunity("evening-contact", day, window, "foreground", null)];
      },
      async decide(_op, signal) {
        if (!available()) return { kind: "decline" };
        const choice = validateChoice(await agent.decide({
          self: { id: actor, profile }, scene: { location: "手机私信", visibleCharacterIds: [actor] },
          playerText: `【系统提供联系机会，玩家未发言】${reason}。你可以发送，也可以选择不发。`, recentPublicDialogue: [],
        }, [send, decline], signal), [send, decline]);
        return choice.capability === send.id ? { kind: "complete", candidate: { text: choice.args.text } } : { kind: "decline" };
      },
    } satisfies OpportunityProviderV1);
  },
};
