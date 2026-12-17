import { PERCEPTION_V1, type PerceptionV1 } from "../../sdk/services/perception.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { EVIDENCE_V1, type EvidenceV1 } from "../../sdk/services/evidence.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../../sdk/services/day-clock.ts";
import { DAILY_COMMIT, DAILY_MEMORY_V2, parseDailyProposal, type DailyMemory, type DailyMemoryV2, type DayRange } from "../../sdk/services/daily-memory.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import { PENDING_MEMORY_V1, type PendingMemoryV1 } from "../../sdk/services/recall.ts";
import {EVIDENCE_V2,type EventEvidenceV2,type EventEvidenceRecord} from "../../sdk/services/evidence-events.ts";
import {DAILY_MEMORY_V3,PENDING_MEMORY_V2,type EventDailyMemory,type EventPendingMemory} from "../../sdk/services/event-consumers.ts";
import type {EvidenceRecord} from "../../sdk/services/evidence.ts";
import { EVIDENCE_OCCURRENCE_V1, type EvidenceOccurrenceV1 } from "../../sdk/services/evidence-occurrence.ts";

type Actor = { id: string; next: number; after: number; days: DailyMemory[] };
type State = { actors: Actor[] };
const fail = (): never => { throw Error("daily_memory_invalid"); };
const num = (v: unknown, min: number): number => typeof v === "number" && Number.isSafeInteger(v) && v >= min ? v : fail();
const state = (v: Json) => object(v) as unknown as State;
const actor = (s: State, id: unknown) => s.actors.find(a => a.id === id) ?? fail();
export function dailyMemoryStore(cognitionSource: string, pending = false, events=false, useOccurrence = false, perceived = false): PluginModule {
  if (useOccurrence && !events) throw Error("daily_occurrence_requires_events");
  return { id: "daily-memory", version: useOccurrence ? "3.1.0" : events?"3.0.0":pending ? "2.1.0" : "2.0.0", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, events?EVIDENCE_V2:EVIDENCE_V1, DAY_CLOCK_V1, cognitionSource, ...(perceived ? [PERCEPTION_V1] : []), ...(useOccurrence ? [EVIDENCE_OCCURRENCE_V1] : [])], provides: [events?DAILY_MEMORY_V3:DAILY_MEMORY_V2, ...(pending ? [events?PENDING_MEMORY_V2:PENDING_MEMORY_V1] : [])], apply(ctx, config) {
    const c = object(config);
    if (c.cognitionSource !== cognitionSource || !Array.isArray(c.actors) || !c.actors.length || c.actors.length > 128 || c.actors.some(a => typeof a !== "string" || !a.trim() || a.length > 160) || new Set(c.actors).size !== c.actors.length) fail();
    const ids = c.actors as string[], evidence = ctx.get(events?EVIDENCE_V2:EVIDENCE_V1) as EvidenceV1|EventEvidenceV2, clock = ctx.get(DAY_CLOCK_V1) as DayClockV1, cognition = ctx.get(cognitionSource) as ContextSourceV1;
    const perception = perceived ? ctx.get(PERCEPTION_V1) as PerceptionV1 : undefined;
    function perceivedRecords(id: string, records: (EventEvidenceRecord | EvidenceRecord)[]) {
      if (!perception) return records;
      const view = perception.view(id);
      return records.map(e => "audience" in e ? view.evidence(e) : fail());
    }
    const occurrence = useOccurrence ? ctx.get(EVIDENCE_OCCURRENCE_V1) as EvidenceOccurrenceV1 : undefined;
    const owned=(e:EvidenceRecord|EventEvidenceRecord,id:string)=>"audience" in e?e.audience.includes(id):e.recipientId===id;
    const select = (a: Actor, r: DayRange) => {
      if (num(r.day, 1) !== a.next || r.day >= clock.day() || num(r.after, 0) !== a.after ||
        num(r.through, r.after + 1) <= r.after || num(r.evidenceThrough, 0) > evidence.cursor() ||
        (occurrence ? occurrence.pending() : r.evidenceThrough >= r.through)) throw Error("daily_range_stale");
      const records = evidence.read(a.id).filter(e => occurrence
        ? "time" in e && e.time?.day === r.day
        : e.sourceSequence > r.after && e.sourceSequence < r.through
      ).sort((x, y) => x.sourceSequence - y.sourceSequence);
      if (occurrence && records.some(e => e.sourceSequence > r.evidenceThrough)) throw Error("daily_range_stale");
      if(records.some(e=>!owned(e,a.id)||("audience" in e&&e.time?.day!==r.day)))throw Error("daily_evidence_invalid");return records;
    };
    const domain = domainRegistry(ctx).register({ namespace: "daily-memory", initial: { actors: ids.map(id => ({ id, next: 1, after: 0, days: [] })) }, commands: {}, reducers: {
      "daily-memory.consolidated": (s, p) => {
        const st = state(s), event = object(p), a = actor(st, event.actorId), day = num(event.day, 1), through = num(event.through, a.after + 1);
        if (day !== a.next) throw Error("daily_range_stale");
        return { actors: st.actors.map(x => x === a ? { ...x, next: day + 1, after: through, days: event.memory === null ? x.days : [...x.days, event.memory] } : x) } as Json;
      },
    } });
    ctx.effect(() => domain.dispose);
    const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(DAILY_COMMIT, (s, req, candidate) => {
      const q = object(req), a = actor(state(s), q.actorId), r = object(q.range) as unknown as DayRange, records = select(a, r);
      const proposal = parseDailyProposal(candidate), allowed = new Set(records.map(e => e.id));
      if (records.some(e => !owned(e,a.id)) || proposal.entries.some(e => e.evidenceIds.some(id => !allowed.has(id)))) throw Error("daily_evidence_invalid");
      const memory = records.length ? { actorId: a.id, day: r.day, entries: proposal.entries.map((entry, index) => ({ ...entry, id: JSON.stringify([a.id, r.day, index]) })), summary: proposal.summary } : null;
      return [{ type: "daily-memory.consolidated", payload: { actorId: a.id, day: r.day, through: r.through, memory } }];
    });
    ctx.effect(() => dispose);
    const service: Omit<DailyMemoryV2,"plan">&{plan(id:string,r:DayRange):{actorId:string;day:number;evidence:(EvidenceRecord|EventEvidenceRecord)[];cognition:string[]}} = {
      actors: () => [...ids], nextDay: id => actor(state(domain.read()), id).next, read: id => actor(state(domain.read()), id).days,
      plan(id, r) {
        const records = select(actor(state(domain.read()), id), r);
        if(records.some(e=>!owned(e,id)))throw Error("daily_evidence_invalid");
        const fragments = records.length ? cognition.read({ scope: "actor", actorId: id, location: records.at(-1)!.location??"", visibleCharacterIds: [id], playerText: "" }) : [];
        return { actorId: id, day: r.day, evidence: perceivedRecords(id, records), cognition: fragments.filter(f => f.audience.kind === "actor" && f.audience.actorId === id && f.stability !== "dynamic").map(f => f.text) };
      },
    };
    ctx.provide(events?DAILY_MEMORY_V3:DAILY_MEMORY_V2, service as DailyMemoryV2|EventDailyMemory);
    if (pending) ctx.provide(events?PENDING_MEMORY_V2:PENDING_MEMORY_V1, { read(id:string) {
      const a = actor(state(domain.read()), id);
      const day = clock.day();
      return { day: a.next === day ? day : null, evidence: perceivedRecords(id, evidence.read(id).filter(e => owned(e,id) && (occurrence
        ? "time" in e && e.time !== null && e.time.day >= a.next
        : e.sourceSequence > a.after))) };
    } } as PendingMemoryV1|EventPendingMemory);
  } };
}
