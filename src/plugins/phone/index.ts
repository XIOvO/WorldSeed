import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { PHONE_V1, PHONE_OPPORTUNITY, type PhoneV1, type PhoneMessage, type Appointment, type PhoneContact } from "../../sdk/services/phone.ts";
import { WORLD_CALENDAR_V1, type WorldCalendarV1 } from "../../sdk/services/calendar.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { DECISION_V1, type DecisionV1 } from "../../sdk/services/turn.ts";
import { opportunities, type Job } from "./opportunities.ts";

import {socialRules, socialOpportunities, stickerLabel, type Post} from "./social.ts";

export type Thread = {
  id: number; title: string; members: string[]; messages: PhoneMessage[]; readThrough: number;
  pending: { actor: string; message: number; due: number; later: boolean }[];
};
export type State = { posts?: Post[]; threads: Thread[]; plans: Appointment[]; next: number };
export const fail = (): never => { throw Error("phone_invalid"); };
const text = (v: unknown, max: number): v is string => typeof v === "string" && !!v.trim() && v.length <= max;
const state = (s: Json) => s as unknown as State;
const thread = (s: State, id: unknown) => s.threads.find(t => t.id === id) ?? fail();
const direct = (s: State, actor: string) => s.threads.find(t => t.members.length === 1 && t.members[0] === actor);
const stamp = (item: {date: string; time: string}) => item.date + "T" + item.time.slice(0, 5);
const json = (v: State | PhoneMessage): Json => v as unknown as Json;
const change = (s: State, id: number, fn: (t: Thread) => Thread) =>
  json({ ...s, threads: s.threads.map(t => t.id === id ? fn(t) : t) });

import {allowed,type Catalog} from "./catalog.ts";
export const phone=phoneWithCatalog();
export function phoneWithCatalog(catalog:Catalog=()=>[]):PluginModule { return {
  id: "phone", version: "1.0.0",
  inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, WORLD_CLOCK_V1, WORLD_CALENDAR_V1, DECISION_V1],
  provides: [PHONE_V1, PHONE_OPPORTUNITY],
  apply(ctx, config) {
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const calendar = ctx.get(WORLD_CALENDAR_V1) as WorldCalendarV1;
    const social = object(config).social === true;
    const rules = socialRules(clock);
    const roster = object(config).contacts as PhoneContact[];
    if (!Array.isArray(roster) || !roster.length || roster.length > 32 || roster.some(c =>
      !c || !text(c.actor,160) || !text(c.name,40) || (c.outreach !== undefined && (!c.outreach ||
        !Number.isInteger(c.outreach.hour) || c.outreach.hour < 0 || c.outreach.hour > 23 || !text(c.outreach.reason,240)))) ||
        new Set(roster.map(c => c.actor)).size !== roster.length) return fail();
    const contact = (actor: string) => roster.find(c => c.actor === actor) ?? fail();
    function post(s: State, t: Thread, actor: string | null, body: unknown) {
      if (!text(body,600) || (actor !== null && !t.members.includes(actor))) return fail();
      const { date, time } = clock.view();
      const custom=social && /^\[sticker:(usr_[a-z0-9_]+)\]$/.exec(body);
      const item=custom ? catalog().find(x=>x.id===custom[1]) : undefined;
      if(custom && (!item || !allowed(item,actor)))return fail();
      const label = item?.label ?? (social ? stickerLabel(body) : null);
      const entry = { id:s.next, thread:t.id, actor, text:body, date, time, audience:t.members, ...(label?{stickerLabel:label}:{}) };
      return { type: "phone.posted", payload: json(entry) };
    }
    const domain = domainRegistry(ctx).register({
      namespace: "phone", initial: { threads: [], plans: [], next: 1 },
      commands: {
        ...(social?{"phone.social":(s:Json,p:Json)=>rules.write(state(s),null,p)}:{}),
        "phone.initial-contacts"(s,p) {
          const {actors}=object(p);
          if(state(s).threads.length || !Array.isArray(actors) || !actors.length ||
             actors.length>roster.length || new Set(actors).size!==actors.length) return fail();
          return actors.map(actor=>{
            if(typeof actor!=="string") return fail();
            return {type:"phone.created",payload:{title:contact(actor).name,members:[actor]}};
          });
        },
        "phone.contact"(s, p) {
          const { actor } = object(p);
          if (typeof actor !== "string" || direct(state(s), actor)) return fail();
          return [{ type: "phone.created", payload: { title: contact(actor).name, members:[actor] } }];
        },
        "phone.group"(s, p) {
          const { title, members } = object(p);
          if (!text(title,40) || !Array.isArray(members) || members.length < 2 || members.length > 8 ||
              new Set(members).size !== members.length || members.some(m => typeof m !== "string" || !direct(state(s),m))) return fail();
          return [{ type:"phone.created", payload: { title, members } }];
        },
        "phone.send"(s, p) {
          const { id, body } = object(p);
          return [post(state(s), thread(state(s),id), null, body)];
        },
        "phone.read"(s, p) {
          const t = thread(state(s),object(p).id);
          return [{ type:"phone.opened", payload: { id:t.id, through:t.messages.at(-1)?.id ?? 0 } }];
        },
        "phone.plan"(s, p) {
          const { date, time, title, messageId } = object(p);
          if (typeof date !== "string" || !text(title,100) || typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
              stamp({date,time}) < stamp(clock.view()) ||
              (messageId !== null && !state(s).threads.some(t => t.messages.some(m => m.id === messageId)))) return fail();
          calendar.on(date);
          return [{ type:"phone.planned", payload: { id:state(s).next, date, time, title, messageId, dismissed:false } }];
        },
        "phone.cancel"(s, p) { return planAction(state(s), object(p).id, false); },
        "phone.dismiss"(s, p) { return planAction(state(s), object(p).id, true); },
      },
      reducers: {
        ...(social?{"phone.published":rules.reduce,"phone.commented":rules.reduce,"phone.liked":rules.reduce}:{}),
        "phone.created"(s, p) {
          const st = state(s), { title, members } = object(p) as Pick<Thread,"title"|"members">;
          return json({ ...st, threads:[...st.threads, { id:st.threads.length+1, title, members, messages:[], readThrough:0, pending:[] }] });
        },
        "phone.opened"(s, p) {
          const { id, through } = object(p) as { id:number; through:number };
          return change(state(s),id,t => ({ ...t, readThrough:through }));
        },
        "phone.posted"(s, p) {
          const m = p as PhoneMessage;
          return change({ ...state(s), next:m.id+1 },m.thread,t => ({ ...t, messages:[...t.messages,m],
            pending: m.actor === null ? t.members.map(actor => ({actor,message:m.id,due:0,later:false}))
              : t.pending.filter(r => r.actor !== m.actor) }));
        },
        "phone.deferred"(s, p) {
          const { id, actor, due } = object(p) as {id:number;actor:string;due:number};
          return change(state(s),id,t => ({ ...t, pending:t.pending.map(r => r.actor === actor ? {...r,due,later:true} : r) }));
        },
        "phone.silent"(s, p) {
          const { id, actor } = object(p) as Job;
          return change(state(s),id,t => ({ ...t, pending:t.pending.filter(r => r.actor !== actor) }));
        },
        "phone.planned"(s,p) { return json({ ...state(s), next:state(s).next+1, plans:[...state(s).plans,p as Appointment] }); },
        "phone.cancelled"(s,p) { return json({ ...state(s), plans:state(s).plans.filter(a => a.id !== p) }); },
        "phone.dismissed"(s,p) { return json({ ...state(s), plans:state(s).plans.map(a => a.id === p ? {...a,dismissed:true} : a) }); },
      },
    });
    ctx.effect(() => domain.dispose);
    const read = () => state(domain.read());
    const due = (a: Appointment) => !a.dismissed && stamp(a) <= stamp(clock.view());
    function planAction(s: State, id: Json, dismiss: boolean) {
      const a = s.plans.find(a => a.id === id);
      if (!a || (dismiss && !due(a))) return fail();
      return [{type:dismiss ? "phone.dismissed" : "phone.cancelled", payload:a.id}];
    }
    const sorted = (plans: Appointment[]) => plans.sort((a,b) => stamp(a).localeCompare(stamp(b)));
    ctx.provide(PHONE_V1, {
      ...(social?{timeline:()=>[...(read().posts??[])].reverse()}:{}),
      contacts: () => read().threads.filter(t => t.members.length === 1).map(t => ({actor:t.members[0], name:t.title, thread:t.id})),
      inbox: () => read().threads.map(t => ({id:t.id,title:t.title,members:t.members,latest:t.messages.at(-1) ?? null,
        unread:t.messages.filter(m => m.actor !== null && m.id > t.readThrough).length}))
        .sort((a,b) => (b.latest?.id ?? 0)-(a.latest?.id ?? 0)),
      history: id => thread(read(),id).messages,
      calendar(date = clock.view().date) { return {...calendar.on(date),personal:sorted(read().plans.filter(a => a.date === date))}; },
      reminders: () => sorted(read().plans.filter(due)),
    } satisfies PhoneV1);
    const agent=ctx.get(DECISION_V1) as DecisionV1;
    const base=opportunities(read,contact,agent,social,catalog);
    ctx.provide(PHONE_OPPORTUNITY, social?socialOpportunities(base,read,agent):base);
    ctx.effect(() => (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register("phone.resolve",(s, request, candidate) => {
      if (social && "post" in object(request)) return rules.settle(state(s),request as Parameters<typeof rules.settle>[1],candidate);
      const { id, actor, message } = object(request) as Job;
      const t = thread(state(s),id), pending = t.pending.find(r => r.actor === actor);
      const { action, body, date, time, place } = object(candidate);
      const now = clock.view().second;
      if (!t.members.includes(actor) || (message === null ? t.members.length !== 1 || pending || !contact(actor).outreach :
        !pending || pending.message !== message || pending.due > now)) return fail();
      if (action === "send") return [post(state(s),t,actor,body)];
      if (action === "plan" && t.members.length === 1 && typeof date === "string" && typeof time === "string" &&
          /^([01]\d|2[0-3]):[0-5]\d$/.test(time) && text(place, 40) && stamp({date,time}) >= stamp(clock.view())) {
        calendar.on(date);
        const posted = post(state(s), t, actor, body);
        const planned = {
          type: "phone.planned",
          payload: { id: state(s).next + 1, date, time, title: `${actor} · ${place}`, actor, place, messageId: state(s).next, dismissed: false },
        };
        return [posted, planned];
      }
      if (!pending) return fail();
      if (action === "later" && !pending.later) return [{type:"phone.deferred",payload:{id,actor,due:now+300}}];
      if (action === "silent") return [{type:"phone.silent",payload:{id,actor}}];
      return fail();
    }));
  },
}; }
