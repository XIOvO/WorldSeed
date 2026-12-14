import { object, type WorldProfile } from "../sdk/index.ts";
import { CALENDAR_CONTEXT_V1 } from "../sdk/services/calendar.ts";
import type { ContextSourceBinding } from "../sdk/services/context.ts";
import { calendar, type CalendarConfig } from "../plugins/calendar/index.ts";
import { calendarContext } from "../plugins/calendar-context/index.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import { speechDuration } from "../plugins/speech-duration/index.ts";
import { worldClock } from "../plugins/world-clock/index.ts";
import { campus } from "./profiles.ts";

export const campusCalendar: CalendarConfig = {
  templates: [
    { id: "rest", label: "休息日", flags: { schoolOpen: false, classes: false } },
    { id: "school", label: "正常上课", flags: { schoolOpen: true, classes: true } },
  ],
  fallback: "rest",
  weekly: [{ weekdays: [1, 2, 3, 4, 5], template: "school" }],
  exceptions: [
    { date: "2025-09-20", label: "校园祭，学校开放，停课", flags: { schoolOpen: true } },
    { date: "2025-09-22", template: "rest", label: "校园祭补休，学校关闭" },
  ],
  activities: [
    { id: "festival-opening", date: "2025-09-20", time: "09:30", title: "操场开幕式", public: true },
    { id: "book-exchange", date: "2025-09-20", time: "14:00", title: "图书馆换书会", public: true },
  ],
};

/** Opt-in profile. Supply the clock before the context builder, if present. */
export function withCalendar(base: WorldProfile, config: CalendarConfig): WorldProfile {
  const plugins: WorldProfile["plugins"][number][] = [];
  const services = [{ module: calendar, config }, { module: calendarContext, config: null }];
  for (const p of base.plugins) {
    if (p.module.id !== "context-builder") { plugins.push(p); continue; }
    const settings = object(p.config);
    const sources = [...settings.sources as unknown as ContextSourceBinding[], { service: CALENDAR_CONTEXT_V1, scope: "public" as const }];
    plugins.push(...services, { module: contextBuilder(sources), config: { ...settings, sources: sources.map(s => ({ ...s })) } });
  }
  if (!base.plugins.some(p => p.module.id === "context-builder")) plugins.push(...services);
  return { id: base.id + "-calendar", plugins };
}

export const calendarCampus = withCalendar({ id: campus.id, plugins: [
  { module: speechDuration, config: { charactersPerMinute: 300 } },
  { module: worldClock, config: { date: "2025-09-19", secondOfDay: 9 * 3600 } },
  ...campus.plugins,
] }, campusCalendar);
