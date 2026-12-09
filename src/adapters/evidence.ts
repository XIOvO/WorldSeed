import type { Event, WorldProfile } from "../sdk/index.ts";
import { boot } from "../host/boot.ts";
import { EVIDENCE_DELIVER, EVIDENCE_V1, type EvidenceV1 } from "../sdk/services/evidence.ts";
import type { TurnCommitPort, TurnRequest, TurnV1 } from "../sdk/services/turn.ts";
import { runTurn } from "./turn.ts";
import {EVIDENCE_V2,EVIDENCE_EVENT_DELIVER,EVENT_TIME_V1,type EventEvidenceV2,type EventTimeV1} from "../sdk/services/evidence-events.ts";
import { EVIDENCE_OCCURRENCE_V1, type EvidenceOccurrenceV1 } from "../sdk/services/evidence-occurrence.ts";

export interface EvidenceHost extends TurnCommitPort {
  history(): Event[];
  service<T>(name: string): T | undefined;
}
export interface EvidenceSync { processed: number; remaining: number; failure?: { sourceSequence: number; reason: string } }

/** Only the trusted application reads the full log. No caller-supplied event or audience. */
export function catchUpEvidence(host: EvidenceHost, limit = 128): EvidenceSync {
  const archive=host.service<EventEvidenceV2>(EVIDENCE_V2),evidence = archive??host.service<EvidenceV1>(EVIDENCE_V1);
  if (!evidence) return { processed: 0, remaining: 0 };
  if (!Number.isInteger(limit) || limit < 1 || limit > 1024) throw Error("evidence_limit_invalid");
  const cursor = evidence.cursor();
  const history=host.history(),pending = history.filter(e => e.sequence > cursor && evidence.supports(e.type)).sort((a, b) => a.sequence - b.sequence);
  let timeline:ReturnType<EventTimeV1["timeline"]>|undefined;
  const occurrence = archive && host.service<EvidenceOccurrenceV1>(EVIDENCE_OCCURRENCE_V1);
  if(archive&&pending.length){try{timeline=host.service<EventTimeV1>(EVENT_TIME_V1)?.timeline(history);}catch{return {processed:0,remaining:pending.length,failure:{sourceSequence:pending[0].sequence,reason:"event_time_history_invalid"}};}}
  let processed = 0;
  for (const source of pending.slice(0, limit)) {
    try {
      const payload={sequence:source.sequence,commandId:source.commandId,type:source.type,payload:source.payload};
      const committed = timeline?.get(source.sequence);
      if ((timeline || occurrence) && !committed) throw Error("event_time_missing");
      const stamp = committed && occurrence ? occurrence.time(source, committed) : committed;
      const prepared = host.prepare({ id: `evidence:${source.sequence}`, type: archive?EVIDENCE_EVENT_DELIVER:EVIDENCE_DELIVER, payload: archive?{event:payload,time:stamp?{...stamp}:null}:payload });
      if (prepared.kind === "ready") {
        try { host.executePrepared(prepared.ticket, null); } finally { try { host.cancelPrepared(prepared.ticket); } catch { /* may already be closed */ } }
      }
      processed++;
    } catch {
      return { processed, remaining: pending.length - processed, failure: { sourceSequence: source.sequence, reason: "evidence_delivery_failed" } };
    }
  }
  return { processed, remaining: pending.length - processed };
}

/** Explicit app integration; startup calls catchUpEvidence, then this runs after each turn. */
export async function runEvidenceTurn(host: EvidenceHost, turn: TurnV1, input: TurnRequest, signal?: AbortSignal) {
  const result = await runTurn(host, turn, input, signal);
  return { turn: result, evidence: catchUpEvidence(host) };
}

/** Trusted application startup, not a second runtime. The caller retains any failure/backlog report. */
export async function openEvidenceWorld(profile: WorldProfile, path = ":memory:") {
  const host = await boot(profile, path);
  try { return { host, evidence: catchUpEvidence(host) }; }
  catch (error) { await host.close(); throw error; }
}
