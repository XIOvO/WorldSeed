import { object, string, type Json, type WorldProfile } from "../sdk/index.ts";
import { dailyMemoryStore } from "../plugins/daily-memory/index.ts";
import { eventEvidenceStore } from "../plugins/evidence/events.ts";
import { independentActivityNavigation } from "../plugins/navigation/timed.ts";
import { worldSchedule } from "../plugins/schedule/index.ts";
import { NPC_TRAVEL_METADATA, npcTravelEvents, npcTravelMetadata, scheduledEvidenceOccurrence } from "../plugins/schedule/evidence.ts";
import { EVENT_TIME_V1, type EventMetadataBinding } from "../sdk/services/evidence-events.ts";
import { DAILY_MEMORY_V3, PENDING_MEMORY_V2 } from "../sdk/services/event-consumers.ts";

type ComposedProfile<T extends WorldProfile> = Omit<T, keyof WorldProfile> & WorldProfile;

/** Apply to the existing activity-clock campus. Other campus profiles retain their pins. */
export function withWorldSchedule<T extends WorldProfile>(base: T, config: Json): ComposedProfile<T> {
  if (!base.plugins.some(p => p.module.id === "navigation" && p.module.version === "3.0.0")) throw Error("schedule_profile_navigation_missing");
  const plugins = base.plugins.map(p => p.module.id === "navigation" ? { ...p, module: independentActivityNavigation } : p);
  return { ...base, id: `${base.id}-schedule`, plugins: [...plugins, { module: worldSchedule, config }] };
}

export function scheduledCampus<T extends WorldProfile>(base: T): ComposedProfile<T> {
  return withWorldSchedule(base, {
    trips: [{ id: "monitor-library", actor: "班长", from: "教室", to: "图书馆", at: 8 * 3600 + 20 * 60 }],
    notices: [{ id: "reading-room", title: "校园读书会开始", at: 9 * 3600 }],
  });
}

/** Cold opt-in for a scheduled profile already using event-based memory. */
export function withScheduledEvidence<T extends WorldProfile>(base: T): ComposedProfile<T> {
  const schedule = base.plugins.find(entry => entry.module.id === worldSchedule.id);
  const archive = base.plugins.find(entry => entry.module.id === "evidence" && entry.module.version === "2.0.0");
  const memory = base.plugins.find(entry => entry.module.id === "daily-memory" && entry.module.provides.includes(DAILY_MEMORY_V3));
  if (!schedule || !archive || !memory || memory.module.version !== "3.0.0" ||
      !base.plugins.some(entry => entry.module.provides.includes(EVENT_TIME_V1))) {
    throw Error("scheduled_evidence_profile_invalid");
  }
  const sources = [
    ...object(archive.config).sources as unknown as EventMetadataBinding[],
    ...npcTravelEvents.map(eventType => ({ eventType, service: NPC_TRAVEL_METADATA })),
  ];
  const plugins: WorldProfile["plugins"][number][] = [];
  for (const entry of base.plugins) {
    if (entry === schedule) continue;
    if (entry === archive) {
      plugins.push(schedule, { module: scheduledEvidenceOccurrence, config: null }, { module: npcTravelMetadata, config: null },
        { module: eventEvidenceStore(sources), config: { sources: sources.map(source => ({ ...source })) } });
    } else if (entry === memory) {
      const cognitionSource = string(object(entry.config).cognitionSource);
      plugins.push({ ...entry, module: dailyMemoryStore(cognitionSource, entry.module.provides.includes(PENDING_MEMORY_V2), true, true) });
    } else {
      plugins.push(entry);
    }
  }
  return { ...base, id: `${base.id}-scheduled-evidence`, plugins };
}
