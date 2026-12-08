import type { Command, Receipt } from "../sdk/index.ts";
import type { AtomicGroupPort } from "../sdk/services/atomic-group.ts";
import { EVENT_TIME_V1, type EventTimeV1 } from "../sdk/services/evidence-events.ts";
import { GM_V1, type GmV1, type ScheduledOpportunity } from "../sdk/services/gm.ts";
import type { EvidenceHost } from "./evidence.ts";

interface GmHost extends EvidenceHost, AtomicGroupPort { execute(command: Command): Receipt }
const effectPrefix = "gm:effect:";
const sourceLimit = 24;

export async function runGm(host: GmHost, signal: AbortSignal) {
  if (signal.aborted) return null;
  const gm = host.service<GmV1>(GM_V1);
  if (!gm) return null;
  const result = { completed: 0, declined: 0, expired: 0, pending: false, failure: false };
  const relevant = (event: ReturnType<GmHost["history"]>[number]) => gm.handles(event.type) && !event.commandId.startsWith(effectPrefix);

  function finish(op: ScheduledOpportunity, outcome: "completed" | "declined" | "expired"): Command {
    return { id: `gm:finish:${op.source}`, type: "gm.finish", payload: { id: op.id, source: op.source, outcome } };
  }

  async function dispatch(op: ScheduledOpportunity, now: number) {
    signal.throwIfAborted();
    if (now >= op.expires) { host.execute(finish(op, "expired")); result.expired++; return; }
    const provider = gm!.provider(op.provider);
    const done = finish(op, "completed");
    const request = host.prepareGroup({ id: `${effectPrefix}${op.source}`, steps: [
      { type: provider.command, mode: "prepared", payload: op.payload },
      { type: done.type, mode: "sync", payload: done.payload },
    ] }, signal);
    if (request.kind === "committed") throw Error("gm_pending_already_committed");
    try {
      const decision = await provider.decide(op, signal);
      signal.throwIfAborted();
      if (decision.kind === "decline") {
        if (host.history().at(-1)?.sequence !== request.ticket.revision) throw Error("gm_decision_stale");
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
    const remaining = history.map((event, index) => ({ event, index })).filter(({ event }) => event.sequence > cursor && relevant(event));
    if (!remaining.length && !gm.pending()) return result;
    const eventTime = host.service<EventTimeV1>(EVENT_TIME_V1);
    if (!eventTime) throw Error("gm_event_time_missing");
    const timeline = eventTime.timeline(history);
    const now = timeline.get(history.at(-1)!.sequence)!.second;
    const pending = gm.pending();
    if (pending) await dispatch(pending, now);
    for (const { event, index } of remaining.filter(({ event }) => event.sequence > gm.cursor()).slice(0, sourceLimit)) {
      signal.throwIfAborted();
      const from = index === 0 ? gm.initialSecond : timeline.get(history[index - 1].sequence)!.second;
      const to = timeline.get(event.sequence)!.second;
      const next = gm.select({ event, from, to, now });
      if (!next) { host.execute({ id: `gm:skip:${event.sequence}`, type: "gm.skip", payload: { source: event.sequence } }); continue; }
      host.execute({ id: `gm:schedule:${event.sequence}`, type: "gm.schedule", payload: { ...next } });
      await dispatch(next, now);
    }
    const processedThrough = gm.cursor();
    result.pending = remaining.some(({ event }) => event.sequence > processedThrough);
  } catch {
    result.pending = true;
    result.failure = true;
  }
  return result;
}
