import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type Candidate, type PluginModule } from "../../sdk/index.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../../sdk/services/day-clock.ts";
import { WORLD_CLOCK_V1, SPEECH_DURATION_V1, type WorldClockV1, type SpeechDurationV1, type ActivityBoundary } from "../../sdk/services/world-clock.ts";
import {ACTIVITY_CLOCK_V1,DURATION_SETTLE,validCompletionService,type ActivityClockV1,type ControlledActivity} from "../../sdk/services/activity-clock.ts";
import {PREPARED_REGISTRY,type PreparedRegistry} from "../../sdk/services/prepared.ts";

const DAY = 86400, MAX_ADVANCE = 31 * DAY;
const valid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const fail = (): never => { throw Error("clock_invalid"); };
const day = (n: number) => Math.floor(n / DAY) + 1;
function state(s: Json) {
  const x = object(s); if (!valid(x.second)) return fail();
  const a = x.activity;
  if (a !== null) {
    const r = object(a); if (typeof r.id !== "string" || typeof r.label !== "string" || !valid(r.endSecond) || r.endSecond < x.second) return fail();
  }
  const origin = x.openingEpoch;
  if(origin!==undefined && (typeof origin!=="number" || !Number.isSafeInteger(origin)))return fail();
  return { ...(origin===undefined?{}:{openingEpoch:origin}), second: x.second, activity: a as unknown as ActivityBoundary | null };
}
const json = (x: unknown) => x as Json;

/** Single clock owner. Time progresses only with committed commands, never wall time. */
function makeClock(timed:boolean,generic=false): PluginModule { return { id: "day-clock", version: generic?"4.0.0":timed?"3.0.0":"2.0.0", inject: generic?[DOMAIN_REGISTRY,PREPARED_REGISTRY]:[DOMAIN_REGISTRY, SPEECH_DURATION_V1], provides: [DAY_CLOCK_V1, WORLD_CLOCK_V1,...(generic?[ACTIVITY_CLOCK_V1]:[])], apply(ctx, config) {
  const c = object(config), startDate = c.date, startSecond = c.secondOfDay;
  if (typeof startDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !valid(startSecond) || startSecond >= DAY) return fail();
  const epoch = Date.parse(startDate + "T00:00:00Z");
  if (!Number.isFinite(epoch) || new Date(epoch).toISOString().slice(0, 10) !== startDate) return fail();
  const limit = (x:ReturnType<typeof state>) => (Date.parse("9999-12-31T23:59:59Z") - (x.openingEpoch??epoch)) / 1000;
  const speech = generic?undefined:ctx.get(SPEECH_DURATION_V1) as SpeechDurationV1;
  const controlled=(a:ActivityBoundary|null):ControlledActivity|null=>{if(!a)return null;const c=(a as ControlledActivity).completionService;if(c!==null&&!validCompletionService(c))return fail();return {...a,completionService:c};};
  const externallyControlled=(a:ActivityBoundary|null)=>generic?controlled(a)?.completionService!=null:timed&&a?.id.startsWith("travel-");
  function advance(s: Json, requested: unknown): Candidate[] {
    const x = state(s); if (!valid(requested) || requested < 1 || requested > MAX_ADVANCE) return fail();
    const end = Math.min(x.second + requested, x.activity?.endSecond ?? Infinity);
    if (!Number.isSafeInteger(end) || end > limit(x)) return fail();
    const events: Candidate[] = [];
    for (let d = day(x.second); d < day(end); d++) events.push({ type: "clock.day-ended", payload: { day: d } });
    const last = day(end) > day(x.second) ? (day(end) - 1) * DAY : x.second;
    if (end > last) events.push({ type: "clock.advanced", payload: { from: last, to: end } });
    if (x.activity && end === x.activity.endSecond) events.push({ type: "clock.activity-ended", payload: { id: x.activity.id, at: end, unconsumedSeconds: requested - (end - x.second) } });
    if (!events.length) return fail();
    return events;
  }
  const domain = domainRegistry(ctx).register({ namespace: "clock", initial: { second: startSecond, activity: null }, commands: {
    ...(c.allowOpeningDate===true ? {"clock.opening-date":(s:Json,p:Json)=>{
      const x=state(s), date=object(p).date;
      if(x.openingEpoch!==undefined||x.second!==startSecond||x.activity||typeof date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(date))return fail();
      const origin=Date.parse(date+"T00:00:00Z");
      if(!Number.isFinite(origin)||new Date(origin).toISOString().slice(0,10)!==date)return fail();
      return [{type:"clock.date-chosen",payload:{origin}}];
    }}:{}),
    "clock.start-activity": (s,p) => {
      const x = state(s), r = object(p);
      if (x.activity || typeof r.id !== "string" || !r.id.trim() || r.id.length > 160 || (!generic&&timed&&r.id.startsWith("travel-")) || (generic&&Object.hasOwn(r,"completionService")&&r.completionService!==null) || typeof r.label !== "string" || !r.label.trim() || r.label.length > 160 || !valid(r.seconds) || r.seconds < 1 || r.seconds > MAX_ADVANCE) return fail();
      const endSecond = x.second + r.seconds;
      if (!Number.isSafeInteger(endSecond) || endSecond > limit(x)) return fail();
      return [{ type: "clock.activity-started", payload: { id: r.id, label: r.label, endSecond,...(generic?{completionService:null}:{}) } }];
    },
    "clock.advance": (s,p) => {if(externallyControlled(state(s).activity))return fail();return advance(s, object(p).seconds);},
    // Timing input only; does not commit speech or manufacture evidence.
    ...(!generic?{"clock.speech-time": (s:Json,p:Json) => {
      const r = object(p); if (timed&&state(s).activity?.id.startsWith("travel-"))return fail();if (!Array.isArray(r.utterances) || r.utterances.some(u => typeof u !== "string")) return fail();
      return advance(s, speech!.seconds(r.utterances as string[]));
    }}:{}),
    "clock.next-day": (s,p) => { const x = state(s); if (p !== null || x.activity) return fail(); return advance(s, day(x.second) * DAY - x.second); },
    ...(timed&&!generic?{"clock.settle":(s:Json,p:Json):Candidate[]=>{
      const x=state(s),r=object(p),utterances=r.utterances;
      if(!Array.isArray(utterances)||utterances.some(u=>typeof u!=="string")||!valid(r.seconds))return fail();
      const estimated=utterances.length?speech!.seconds(utterances as string[]):0;if(!valid(estimated))return fail();
      const spoken=utterances.length?Math.max(1,estimated):0;
      if(!valid(spoken)||spoken>MAX_ADVANCE||spoken>day(x.second)*DAY-x.second||spoken>(x.activity?x.activity.endSecond-x.second:Infinity)||(r.seconds>0&&spoken>r.seconds))throw Error("speech_boundary_exceeded");
      if(r.spokenSeconds!==spoken)throw Error("speech_duration_mismatch");
      const requested=Math.max(r.seconds,spoken);
      if(r.start!==null){
        const a=object(r.start);if(x.activity||typeof a.id!=="string"||!a.id.startsWith("travel-")||a.id.length>160||typeof a.label!=="string"||!a.label.trim()||a.label.length>160||!valid(a.seconds)||a.seconds<1||a.seconds>MAX_ADVANCE||requested!==spoken)return fail();
        const endSecond=x.second+requested+a.seconds;if(!Number.isSafeInteger(endSecond)||endSecond>limit(x))return fail();
        return [...(requested?advance(s,requested):[]),{type:"clock.activity-started",payload:{id:a.id,label:a.label,endSecond}}];
      }
      return advance(s,requested);
    }}:{}),
  }, reducers: {
    ...(c.allowOpeningDate===true ? {"clock.date-chosen":(s:Json,p:Json)=>({...object(s),openingEpoch:object(p).origin})}:{}),
    "clock.activity-started": (s,p) => { const x = state(s); if (x.activity) return fail(); if(generic)controlled(p as unknown as ActivityBoundary);return json({ ...x, activity: p }); },
    "clock.day-ended": (s,p) => { const x = state(s); if (object(p).day !== day(x.second)) return fail(); const second = day(x.second) * DAY; if (x.activity && second > x.activity.endSecond) return fail(); return json({ ...x, second }); },
    "clock.advanced": (s,p) => { const x = state(s), r = object(p); if (r.from !== x.second || !valid(r.to) || r.to <= x.second || day(r.to) !== day(x.second) || (x.activity && r.to > x.activity.endSecond)) return fail(); return json({ ...x, second: r.to }); },
    "clock.activity-ended": (s,p) => { const x = state(s), r = object(p); if (!x.activity || r.id !== x.activity.id || r.at !== x.second || x.activity.endSecond !== x.second || !valid(r.unconsumedSeconds)) return fail(); return json({ ...x, activity: null }); },
  } });
  ctx.effect(() => domain.dispose);
  if(generic){const dispose=(ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(DURATION_SETTLE,(s,p,candidate):Candidate[]=>{
    if(candidate!==null)return fail();const x=state(s),r=object(p),activity=controlled(x.activity);
    if(r.expectedSecond!==x.second||r.expectedActivityId!==(activity?.id??null)||!valid(r.seconds)||r.seconds>MAX_ADVANCE||!valid(r.minimumSeconds)||r.minimumSeconds>r.seconds)return fail();
    const elapsed=Math.min(r.seconds,activity?activity.endSecond-x.second:Infinity);
    if(elapsed<r.minimumSeconds)throw Error("clock_duration_boundary_exceeded");
    if(r.start!==null){const a=object(r.start);if(activity||typeof a.id!=="string"||!a.id.trim()||a.id.length>160||typeof a.label!=="string"||!a.label.trim()||a.label.length>160||!valid(a.seconds)||a.seconds<1||a.seconds>MAX_ADVANCE||(a.completionService!==null&&!validCompletionService(a.completionService)))return fail();
      const endSecond=x.second+r.seconds+a.seconds;if(!Number.isSafeInteger(endSecond)||endSecond>limit(x))return fail();
      return [...(r.seconds?advance(s,r.seconds):[]),{type:"clock.activity-started",payload:{id:a.id,label:a.label,endSecond,completionService:a.completionService}}];}
    return advance(s,r.seconds);
  });ctx.effect(()=>dispose);}
  ctx.provide(DAY_CLOCK_V1, { day: () => day(state(domain.read()).second) } satisfies DayClockV1);
  const view=()=>{ const x = state(domain.read()), date = new Date((x.openingEpoch??epoch) + x.second * 1000), iso = date.toISOString(); return { second: x.second, day: day(x.second), date: iso.slice(0, 10), time: iso.slice(11, 19), weekday: date.getUTCDay(), activity: x.activity }; };
  ctx.provide(WORLD_CLOCK_V1,{view(){const v=view(),a=v.activity;return {...v,activity:a?{id:a.id,label:a.label,endSecond:a.endSecond}:null};}} satisfies WorldClockV1);
  if(generic)ctx.provide(ACTIVITY_CLOCK_V1,{view(){const v=view();return {...v,activity:controlled(v.activity)};}} satisfies ActivityClockV1);
} }; }
export const worldClock=makeClock(false);
export const settlementClock=makeClock(true);
export const activityClock=makeClock(false,true);
