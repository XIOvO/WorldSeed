import type { boot } from "../host/boot.ts";
import type { WorldMaintenanceService, WorldMaintenanceServiceName } from "../sdk/services/world-maintenance.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../sdk/services/day-clock.ts";
import {
  COGNITION_CHECK_V4, DAILY_GENERATOR_V3, DAILY_MEMORY_V3,
  type EventCognitionCheck, type EventDailyMemory,
} from "../sdk/services/event-consumers.ts";
import { reviewCognition } from "./cognition.ts";
import { consolidateDailyMemory } from "./daily-memory.ts";
import { catchUpEvidence, type EvidenceSync } from "./evidence.ts";
import { hasUnprocessedGmSources, runGm } from "./gm.ts";
import { runSchedule } from "./schedule.ts";
import { runStory } from "./story.ts";
import { hasUnprocessedFlagSources, runStoryFlags } from "./story-flags.ts";
import { runStoryLifecycle } from "./story-lifecycle.ts";
import { WORLD_SCHEDULE_V1, type WorldScheduleV1 } from "../sdk/services/schedule.ts";
import { STORY_V1, type StoryV1 } from "../sdk/services/story.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../sdk/services/story-rules.ts";
import { GM_QUEUE_V1, type GmQueueV1 } from "../sdk/services/gm-queue.ts";

const dayPassLimit = 4;
type BatchReport = ReturnType<typeof runStory>;

function combineBatches(before: BatchReport, after: BatchReport): BatchReport {
  if (!before || !after) return after ?? before;
  return { ...after, processed: before.processed + after.processed };
}

type Host = Awaited<ReturnType<typeof boot>>;
type MaintenanceService = { name: WorldMaintenanceServiceName; service: WorldMaintenanceService };

function resolveMaintenanceServices(host: Host, names: readonly WorldMaintenanceServiceName[]): MaintenanceService[] {
  if (new Set(names).size !== names.length) throw Error("world_maintenance_service_duplicate");
  return names.map(name => {
    if (!/^world\.maintenance\.[a-z][a-z0-9-]*\.v1$/.test(name)) throw Error("world_maintenance_service_invalid");
    const service = host.service<WorldMaintenanceService>(name);
    if (typeof service?.run !== "function") throw Error("world_maintenance_service_missing");
    return { name, service };
  });
}

async function runMaintenanceServices(services: readonly MaintenanceService[], signal: AbortSignal) {
  const reports: { service: WorldMaintenanceServiceName; pending: boolean; failure: boolean }[] = [];
  for (const { name, service } of services) {
    if (signal.aborted) break;
    try {
      const result = await service.run(signal);
      signal.throwIfAborted();
      if (typeof result?.pending !== "boolean") throw Error("world_maintenance_result_invalid");
      reports.push({ service: name, pending: result.pending, failure: false });
    } catch {
      reports.push({ service: name, pending: true, failure: true });
    }
  }
  return reports;
}

export function createWorldMaintenance(host: Host, names: readonly WorldMaintenanceServiceName[] = []) {
  const services = resolveMaintenanceServices(host, names);
  const clock = host.service<DayClockV1>(DAY_CLOCK_V1);
  const memory = host.service<EventDailyMemory>(DAILY_MEMORY_V3);
  const cognition = host.service<EventCognitionCheck>(COGNITION_CHECK_V4);
  const deadlines = host.service<WorldScheduleV1>(WORLD_SCHEDULE_V1);
  const flagSource = host.service<StoryFlagsV1>(STORY_FLAGS_V1);
  const gmQueue = host.service<GmQueueV1>(GM_QUEUE_V1);
  if ((memory && (!clock || !host.service(DAILY_GENERATOR_V3))) || (cognition && !memory)) {
    throw Error("player_world_memory_dependencies_missing");
  }

  const memoryDue = (day: number) => memory?.actors().some(actor => memory.nextDay(actor) < day) ?? false;
  const cognitionDue = (day: number) => cognition?.actors().some(actor => cognition.nextDay(actor) < day) ?? false;

  function runStoryPass(signal: AbortSignal) {
    const flags = runStoryFlags(host, signal);
    const ingest = flags?.pending ? null : runStoryLifecycle(host, signal, false);
    const story = flags?.pending || ingest?.pending ? null : runStory(host, signal);
    const offers = flags?.pending || ingest?.pending || story?.pending ? null
      : runStoryLifecycle(host, signal, true, Boolean(story?.processed));
    const lifecycle = offers ?? ingest;
    return { flags, story, lifecycle, pending: Boolean(flags?.pending || story?.pending || lifecycle?.pending) };
  }

  async function maintain(signal: AbortSignal) {
    const schedule = runSchedule(host, signal);
    const before = schedule?.pending ? null : runStoryPass(signal);
    const gm = before && !before.pending ? await runGm(host, signal) : null;
    // Only projections run here. Newly opened opportunities use the next GM dispatch budget.
    const flagsMayHaveSources = Boolean(flagSource && (gm || before?.story?.processed || before?.lifecycle));
    const needsProjection = before && !before.pending && (Boolean(gm?.completed) || flagsMayHaveSources);
    const after = needsProjection ? runStoryPass(signal) : null;
    const flags = combineBatches(before?.flags ?? null, after?.flags ?? null);
    const story = combineBatches(before?.story ?? null, after?.story ?? null);
    const lifecycle = after?.lifecycle ?? before?.lifecycle;
    const extensions = schedule?.pending ? [] : await runMaintenanceServices(services, signal);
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
      if (after && (flags || gm)) {
        const cursor = Math.min(
          flags && flagSource && !flags.pending ? flagSource.cursor() : Infinity,
          gm && gmQueue && !gm.pending ? gmQueue.cursor() : Infinity,
        );
        const history = Number.isFinite(cursor) ? host.historySince(cursor) : [];
        if (flags && flagSource && !flags.pending) flags.pending = hasUnprocessedFlagSources(flagSource, history);
        if (gm && gmQueue && !gm.pending) gm.pending = hasUnprocessedGmSources(gmQueue, history);
      }
      const followupsDue = lifecycle && host.service<StoryV1>(STORY_V1)?.nextBatch() != null;
      pending = signal.aborted || schedule?.pending === true || flags?.pending === true || story?.pending === true || lifecycle?.pending === true || followupsDue === true || gm?.pending === true || extensions.some(step => step.pending) || evidence === null || evidence.remaining > 0 || memoryDue(day) || cognitionDue(day);
    } catch { errors.push("status"); }
    return { evidence, memory: daily, cognition: review, pending, errors, ...(gm ? { gm } : {}), ...(schedule ? { schedule } : {}), ...(flags ? { flags } : {}), ...(story ? { story } : {}), ...(lifecycle ? { lifecycle } : {}), ...(extensions.length ? { extensions } : {}) };
  }

  return {
    maintain,
    beforeCommit() {
      if (deadlines?.nextDue()) throw Error("schedule_pending");
    },
  };
}
