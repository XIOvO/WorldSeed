import type { Command, Receipt } from "../sdk/index.ts";
import type { AtomicGroupPort } from "../sdk/services/atomic-group.ts";
import { WORLD_SCHEDULE_V1, type WorldScheduleV1 } from "../sdk/services/schedule.ts";

interface ScheduleHost extends AtomicGroupPort {
  service<T>(name: string): T | undefined;
  execute(command: Command): Receipt;
}

/** Process authored deadlines ordered by game time. Domain state and cursor move together. */
export function runSchedule(host: ScheduleHost, signal: AbortSignal) {
  if (signal.aborted) return null;
  const schedule = host.service<WorldScheduleV1>(WORLD_SCHEDULE_V1);
  if (!schedule) return null;
  let processed = 0;
  try {
    while (processed < 32) {
      signal.throwIfAborted();
      const next = schedule.nextDue();
      if (!next) break;
      const id = `schedule:${next.id}`, payload = { id: next.id };
      if (next.kind === "notice") host.execute({ id, type: "schedule.consume", payload });
      else {
        const request = host.prepareGroup({ id, steps: [
          { mode: "sync", type: "schedule.consume", payload },
          { mode: "sync", type: "move.npc-boundary", payload: { kind: next.kind, trip: { ...next.trip } } },
        ] }, signal);
        if (request.kind === "committed") throw Error("schedule_cursor_inconsistent");
        try { host.executeGroup(request.ticket, [null, null]); }
        finally { host.cancelGroup(request.ticket); }
      }
      processed++;
    }
    return { processed, pending: schedule.nextDue() !== null, failure: false };
  } catch { return { processed, pending: true, failure: true }; }
}

