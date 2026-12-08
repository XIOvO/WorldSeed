import { boot } from "../host/boot.ts";
import type { WorldProfile } from "../sdk/index.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../sdk/services/day-clock.ts";
import {
  COGNITION_CHECK_V4, DAILY_GENERATOR_V3, DAILY_MEMORY_V3,
  type EventCognitionCheck, type EventDailyMemory,
} from "../sdk/services/event-consumers.ts";
import type { DeclaredPlayerAction } from "../sdk/services/player-capability.ts";
import { reviewCognition } from "./cognition.ts";
import { consolidateDailyMemory } from "./daily-memory.ts";
import { createDeclaredActionSession } from "./declared-player-action.ts";
import { catchUpEvidence, type EvidenceSync } from "./evidence.ts";
import { runGm } from "./gm.ts";
import { runSchedule } from "./schedule.ts";
import { WORLD_SCHEDULE_V1, type WorldScheduleV1 } from "../sdk/services/schedule.ts";

const dayPassLimit = 4;
type Session = ReturnType<typeof createDeclaredActionSession>;
type Settlement = Awaited<ReturnType<Session["confirm"]>>;

/** Trusted application entry for declared actions and optional event-based memory. */
export async function openPlayerWorld(profile: WorldProfile, path = ":memory:") {
  const host = await boot(profile, path);
  try {
    const clock = host.service<DayClockV1>(DAY_CLOCK_V1);
    const memory = host.service<EventDailyMemory>(DAILY_MEMORY_V3);
    const cognition = host.service<EventCognitionCheck>(COGNITION_CHECK_V4);
    const deadlines = host.service<WorldScheduleV1>(WORLD_SCHEDULE_V1);
    if ((memory && (!clock || !host.service(DAILY_GENERATOR_V3))) || (cognition && !memory)) {
      throw Error("player_world_memory_dependencies_missing");
    }
    const session = createDeclaredActionSession(host);
    const lifetime = new AbortController();
    let busy = false;
    let closing: Promise<void> | undefined;

    function checkReady() {
      if (lifetime.signal.aborted) throw Error("player_world_closed");
      if (busy) throw Error("player_world_busy");
    }

    async function exclusive<T>(run: () => Promise<T>): Promise<T> {
      checkReady();
      busy = true;
      try { return await run(); }
      finally { busy = false; }
    }

    const memoryDue = (day: number) => memory?.actors().some(actor => memory.nextDay(actor) < day) ?? false;
    const cognitionDue = (day: number) => cognition?.actors().some(actor => cognition.nextDay(actor) < day) ?? false;

    async function maintain() {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(60_000)]);
      const schedule = runSchedule(host, signal);
      const gm = schedule?.pending ? null : await runGm(host, signal);
      let evidence: EvidenceSync | null = null;
      const daily: Awaited<ReturnType<typeof consolidateDailyMemory>> = { processed: 0, recorded: 0, failures: [] };
      const review: Awaited<ReturnType<typeof reviewCognition>> = { processed: 0, revised: 0, failures: [] };
      const errors: ("evidence" | "memory" | "cognition" | "status")[] = [];
      try { evidence = catchUpEvidence(host); }
      catch { errors.push("evidence"); }

      let pending = true;
      try {
        const day = clock?.day() ?? 1;
        for (let pass = 0; pass < dayPassLimit && !signal.aborted; pass++) {
          let progress = 0;
          if (memoryDue(day)) {
            try {
              const result = await consolidateDailyMemory(host, signal);
              daily.processed += result.processed;
              daily.recorded += result.recorded;
              daily.failures.push(...result.failures);
              progress += result.processed;
            } catch { errors.push("memory"); }
          }
          if (!signal.aborted && cognitionDue(day)) {
            try {
              const result = await reviewCognition(host, signal);
              review.processed += result.processed;
              review.revised += result.revised;
              review.failures.push(...result.failures);
              progress += result.processed;
            } catch { errors.push("cognition"); }
          }
          if (!progress || errors.length || evidence?.failure || daily.failures.length || review.failures.length) break;
        }
        pending = signal.aborted || schedule?.pending === true || gm?.pending === true || evidence === null || evidence.remaining > 0 || memoryDue(day) || cognitionDue(day);
      } catch { errors.push("status"); }
      return { evidence, memory: daily, cognition: review, pending, errors, ...(gm ? { gm } : {}), ...(schedule ? { schedule } : {}) };
    }

    // The action receipt stays authoritative even if a later model or projection fails.
    function commit(run: () => Promise<Settlement>) {
      return exclusive(async () => {
        if (deadlines?.nextDue()) throw Error("schedule_pending");
        const settled = await run();
        return { ...settled, maintenance: await maintain() };
      });
    }

    return {
      host,
      startup: await maintain(),
      list: session.list,
      interpret: (input: string, signal?: AbortSignal) => exclusive(() => session.interpret(input, signal)),
      cancel(id: string) { checkReady(); return session.cancel(id); },
      confirm: (id: string, recipients: readonly string[] = [], signal?: AbortSignal) => commit(() => session.confirm(id, recipients, signal)),
      explicit: (action: DeclaredPlayerAction, signal?: AbortSignal) => commit(() => session.explicit(action, signal)),
      speak: (text: string, recipients: readonly string[], signal?: AbortSignal) => commit(() => session.speak(text, recipients, signal)),
      catchUp: () => exclusive(maintain),
      close() {
        if (closing) return closing;
        lifetime.abort();
        session.close();
        return closing = host.close();
      },
    };
  } catch (error) {
    await host.close();
    throw error;
  }
}
