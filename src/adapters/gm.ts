import { createHash } from "node:crypto";
import type { Command, Receipt } from "../sdk/index.ts";
import type { AtomicGroupPort } from "../sdk/services/atomic-group.ts";
import { EVENT_TIME_V1, type EventTimeV1 } from "../sdk/services/evidence-events.ts";
import type { ScheduledOpportunity } from "../sdk/services/gm.ts";
import { GM_QUEUE_V1, type GmQueueV1 } from "../sdk/services/gm-queue.ts";
import type { EvidenceHost } from "./evidence.ts";

interface GmHost extends EvidenceHost, AtomicGroupPort { latestSequence(): number; execute(command: Command): Receipt }
const effectPrefix = "gm:effect:";
const sourceLimit = 24;
const dispatchBudget = { foreground: 1, background: 4 };
const identity = (op: ScheduledOpportunity) => ({ source: op.source, provider: op.provider, id: op.id });
const jobId = (op: ScheduledOpportunity) => createHash("sha256").update(JSON.stringify(identity(op))).digest("hex");
type HistoryEvent = ReturnType<GmHost["history"]>[number];
const isGmSource = (gm: GmQueueV1, event: HistoryEvent) => gm.handles(event.type) && !event.commandId.startsWith(effectPrefix);

export function hasUnprocessedGmSources(gm: GmQueueV1, history: readonly HistoryEvent[]) {
  const cursor = gm.cursor();
  for (let index = history.length - 1; index >= 0 && history[index].sequence > cursor; index--) {
    if (isGmSource(gm, history[index])) return true;
  }
  return false;
}

export async function runGm(host: GmHost, signal: AbortSignal) {
  if (signal.aborted) return null;
  const gm = host.service<GmQueueV1>(GM_QUEUE_V1);
  if (!gm) return null;
  const result = { completed: 0, declined: 0, expired: 0, pending: false, failure: false };

  function finish(op: ScheduledOpportunity, outcome: "completed" | "declined" | "expired"): Command {
    return { id: `gm:finish:${jobId(op)}`, type: "gm.finish", payload: { ...identity(op), outcome } };
  }

  async function dispatch(op: ScheduledOpportunity) {
    signal.throwIfAborted();
    const provider = gm!.provider(op.provider);
    const done = finish(op, "completed");
    const request = host.prepareGroup({ id: `${effectPrefix}${jobId(op)}`, steps: [
      { type: provider.command, mode: "prepared", payload: op.payload },
      { type: done.type, mode: "sync", payload: done.payload },
    ] }, signal);
    if (request.kind === "committed") throw Error("gm_pending_already_committed");
    try {
      const decision = await provider.decide(op, signal);
      signal.throwIfAborted();
      if (decision.kind === "decline") {
        if (host.latestSequence() !== request.ticket.revision) throw Error("gm_decision_stale");
        host.execute(finish(op, "declined"));
        result.declined++;
      } else if (decision.kind === "complete") {
        host.executeGroup(request.ticket, [decision.candidate, null]);
        result.completed++;
      } else throw Error("gm_decision_invalid");
    } finally { try { host.cancelGroup(request.ticket); } catch { /* session may have closed */ } }
  }

  try {
    const history = host.history(), cursor = gm.cursor();
    const remaining = history.map((event, index) => ({ event, index })).filter(({ event }) => event.sequence > cursor && isGmSource(gm, event));
    if (!remaining.length && !gm.queued().length) return result;
    const eventTime = host.service<EventTimeV1>(EVENT_TIME_V1);
    if (!eventTime) throw Error("gm_event_time_missing");
    const timeline = eventTime.timeline(history);
    const now = timeline.get(history.at(-1)!.sequence)!.second;
    for (const { event, index } of remaining.slice(0, sourceLimit)) {
      try {
        signal.throwIfAborted();
        const from = index === 0 ? gm.initialSecond : timeline.get(history[index - 1].sequence)!.second;
        const to = timeline.get(event.sequence)!.second;
        const candidates = gm.candidates({ event, from, to, now });
        host.execute({ id: `gm:ingest:${event.sequence}`, type: "gm.ingest", payload: { source: event.sequence, candidates: candidates.map(op => ({ ...op })) } });
      } catch {
        result.failure = true;
        break; // Keep the source cursor here so a transient collector failure is retryable.
      }
    }
    const jobs = [...gm.queued()].sort((a, b) => a.attempts - b.attempts || b.priority - a.priority || a.expires - b.expires || a.source - b.source);
    const budget = { ...dispatchBudget };
    for (const op of jobs) {
      signal.throwIfAborted();
      if (now >= op.expires) {
        if (result.expired >= sourceLimit) continue;
        host.execute(finish(op, "expired"));
        result.expired++;
      } else if (now >= op.opens && budget[op.scope] > 0) {
        budget[op.scope]--;
        try { await dispatch(op); }
        catch {
          signal.throwIfAborted();
          host.execute({ id: `gm:defer:${jobId(op)}:${op.attempts}`, type: "gm.defer", payload: identity(op) });
          result.failure = true;
        }
      }
    }
    const processedThrough = gm.cursor();
    result.pending = gm.queued().length > 0 || remaining.some(({ event }) => event.sequence > processedThrough);
  } catch {
    result.pending = true;
    result.failure = true;
  }
  return result;
}
