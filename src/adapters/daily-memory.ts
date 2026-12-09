import type { WorldProfile } from "../sdk/index.ts";
import { DAILY_COMMIT, DAILY_GENERATOR_V2, DAILY_MEMORY_V2, parseDailyProposal, type DailyBrief, type DailyGeneratorV2, type DailyMemoryV2, type DailyProposal, type DayRange } from "../sdk/services/daily-memory.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../sdk/services/day-clock.ts";
import { EVIDENCE_V1, type EvidenceV1 } from "../sdk/services/evidence.ts";
import { ModelError } from "../sdk/services/model-error.ts";
import type { TurnRequest, TurnV1 } from "../sdk/services/turn.ts";
import { catchUpEvidence, openEvidenceWorld, runEvidenceTurn, type EvidenceHost } from "./evidence.ts";
import {EVIDENCE_V2,EVENT_TIME_V1,type EventEvidenceV2,type EventTimeV1} from "../sdk/services/evidence-events.ts";
import { EVIDENCE_OCCURRENCE_V1, type EvidenceOccurrenceV1 } from "../sdk/services/evidence-occurrence.ts";
import {DAILY_MEMORY_V3,DAILY_GENERATOR_V3,type EventDailyMemory,type EventDailyBrief,type EventDailyGenerator} from "../sdk/services/event-consumers.ts";

/** Trusted replay adapter derives day ranges from the committed log, never from a model. */
export function closedDays(host: EvidenceHost,events=false): DayRange[] {
  const evidence = events?host.service<EventEvidenceV2>(EVIDENCE_V2)!:host.service<EvidenceV1>(EVIDENCE_V1)!;
  const occurrence = events && host.service<EvidenceOccurrenceV1>(EVIDENCE_OCCURRENCE_V1);
  if (occurrence && occurrence.pending()) return [];
  const history = host.history();
  const ranges: DayRange[] = [];
  let after = 0, evidenceThrough = 0;
  for (const event of history) {
    if (evidence.supports(event.type)) evidenceThrough = event.sequence;
    if (event.type !== "clock.day-ended") continue;
    const day = ranges.length + 1;
    if (JSON.stringify(event.payload) !== JSON.stringify({ day })) throw Error("daily_clock_history_invalid");
    ranges.push({ day, after, through: event.sequence, evidenceThrough });
    after = event.sequence;
  }
  if (host.service<DayClockV1>(DAY_CLOCK_V1)!.day() !== ranges.length + 1) throw Error("daily_clock_history_invalid");
  if (occurrence && ranges.length) {
    const timeline = host.service<EventTimeV1>(EVENT_TIME_V1)?.timeline(history);
    if (!timeline) throw Error("daily_clock_history_invalid");
    for (const range of ranges) range.evidenceThrough = 0;
    for (const event of history) {
      if (!evidence.supports(event.type)) continue;
      const committed = timeline.get(event.sequence);
      if (!committed) throw Error("daily_clock_history_invalid");
      const range = ranges[occurrence.time(event, committed).day - 1];
      if (range) range.evidenceThrough = event.sequence;
    }
  }
  return ranges;
}
async function generateDay<B extends DailyBrief|EventDailyBrief>(generator:{fits(brief:B):boolean;generate(brief:B,signal?:AbortSignal):Promise<unknown>}, brief:B, signal?: AbortSignal): Promise<DailyProposal> {
  if (!brief.evidence.length) return { entries: [], summary: "" };
  const chunks:B[] = [];
  let batch:B = { ...brief, evidence: [] };
  for (const record of brief.evidence) {
    const next = { ...batch, evidence: [...batch.evidence, record] } as B;
    if (generator.fits(next)) { batch = next; continue; }
    if (!batch.evidence.length) throw Error("daily_input_too_large");
    chunks.push(batch); batch = { ...brief, evidence: [record] } as B;
    if (!generator.fits(batch)) throw Error("daily_input_too_large");
  }
  chunks.push(batch);
  const results: DailyProposal[] = [];
  for (const chunk of chunks) {
    if (signal?.aborted) throw Error("prepared_cancelled");
    const result = parseDailyProposal(await generator.generate(structuredClone(chunk), signal));
    const allowed = new Set(chunk.evidence.map(e => e.id));
    if (result.entries.some(e => e.evidenceIds.some(id => !allowed.has(id)))) throw Error("daily_evidence_invalid");
    results.push(result);
  }
  return parseDailyProposal({ entries: results.flatMap(r => r.entries), summary: results.map(r => r.summary).filter(Boolean).join("\n") });
}

const safe = new Set(["daily_range_stale", "daily_input_too_large", "daily_evidence_invalid", "daily_proposal_invalid", "prepared_stale", "prepared_cancelled", "prepared_expired", "daily_clock_history_invalid"]);
export async function consolidateDailyMemory(host: EvidenceHost, signal?: AbortSignal) {
  const eventMemory=host.service<EventDailyMemory>(DAILY_MEMORY_V3);
  if(eventMemory)return consolidate(host,eventMemory,host.service<EventDailyGenerator>(DAILY_GENERATOR_V3),true,signal);
  return consolidate(host,host.service<DailyMemoryV2>(DAILY_MEMORY_V2),host.service<DailyGeneratorV2>(DAILY_GENERATOR_V2),false,signal);
}
async function consolidate<B extends DailyBrief|EventDailyBrief>(host:EvidenceHost,memory:(Omit<DailyMemoryV2,"plan">&{plan(actorId:string,range:DayRange):B})|undefined,generator:{fits(brief:B):boolean;generate(brief:B,signal?:AbortSignal):Promise<unknown>}|undefined,events:boolean,signal?:AbortSignal){
  const result = { processed: 0, recorded: 0, failures: [] as { actorId: string; day: number; reason: string }[] };
  if (!memory) return result;
  if (!generator) throw Error("daily_generator_missing");
  const ranges = closedDays(host,events);
  const evidence = events?host.service<EventEvidenceV2>(EVIDENCE_V2)!:host.service<EvidenceV1>(EVIDENCE_V1)!;
  for (const actorId of memory.actors()) {
    if (signal?.aborted) break;
    const day = memory.nextDay(actorId), range = ranges[day - 1];
    if (!range || evidence.cursor() < range.evidenceThrough) continue;
    try {
      const brief = memory.plan(actorId, range);
      const prepared = host.prepare({ id: `daily-memory:${JSON.stringify([actorId, day])}`, type: DAILY_COMMIT, payload: { actorId, range } }, signal);
      if (prepared.kind === "committed") continue;
      try {
        const proposal = await generateDay(generator, brief, signal);
        host.executePrepared(prepared.ticket, proposal);
        result.processed++; if (brief.evidence.length) result.recorded++;
      } finally { try { host.cancelPrepared(prepared.ticket); } catch { /* already closed */ } }
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      result.failures.push({ actorId, day, reason: error instanceof ModelError ? error.code : safe.has(code) ? code : "daily_generation_failed" });
    }
  }
  return result;
}
export async function openDailyMemoryWorld(profile: WorldProfile, path = ":memory:", signal?: AbortSignal) {
  const opened = await openEvidenceWorld(profile, path);
  try { return { ...opened, memory: await consolidateDailyMemory(opened.host, signal) }; }
  catch (error) { await opened.host.close(); throw error; }
}
export async function runDailyMemoryTurn(host: EvidenceHost, turn: TurnV1, input: TurnRequest, signal?: AbortSignal) {
  const result = await runEvidenceTurn(host, turn, input, signal);
  return { ...result, memory: await consolidateDailyMemory(host, signal) };
}
/** Date advancement remains an ordinary authoritative clock command. */
export async function endMemoryDay(host: EvidenceHost & { execute(command: { id: string; type: string; payload: null }): unknown }, id: string, signal?: AbortSignal) {
  const clock = host.execute({ id, type: "clock.next-day", payload: null });
  return { clock, evidence: catchUpEvidence(host), memory: await consolidateDailyMemory(host, signal) };
}
