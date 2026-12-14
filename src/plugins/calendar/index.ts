import { type Json, type PluginModule } from "../../sdk/index.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { WORLD_CALENDAR_V1, type CalendarDay, type WorldCalendarV1 } from "../../sdk/services/calendar.ts";

type Flags = Record<string, boolean>;
type Template = { id: string; label: string; flags: Flags };
type Exception = { date: string; template?: string; label?: string; flags?: Flags };
export type CalendarConfig = {
  templates: Template[];
  fallback: string;
  weekly: { weekdays: number[]; template: string; startDate?: string; endDate?: string }[];
  exceptions: Exception[];
  activities: { id: string; date: string; time: string; title: string; public?: boolean }[];
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("calendar_invalid");
}
function record(value: unknown, keys?: string[]) {
  check(value && typeof value === "object" && !Array.isArray(value));
  if (keys) check(Object.keys(value).every(k => keys.includes(k)));
}
function name(value: string, limit = 40) {
  check(typeof value === "string" && value.trim() && value.length <= limit && !/[\x00-\x1f]/.test(value));
}
function flags(value: Flags) {
  record(value);
  for (const [key, flag] of Object.entries(value)) {
    check(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(key) && typeof flag === "boolean");
  }
}
function weekday(date: string) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error("calendar_date_invalid");
  const day = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date) throw Error("calendar_date_invalid");
  return day.getUTCDay();
}

function compile(config: Json) {
  record(config, ["templates", "fallback", "weekly", "exceptions", "activities"]);
  const c = config as CalendarConfig;
  check(Array.isArray(c.templates) && Array.isArray(c.weekly) && Array.isArray(c.exceptions) && Array.isArray(c.activities));
  const templates = new Map<string, Template>();
  for (const t of c.templates) {
    record(t, ["id", "label", "flags"]);
    name(t.id); name(t.label); flags(t.flags);
    check(!templates.has(t.id));
    templates.set(t.id, t);
  }
  check(templates.has(c.fallback));
  for (const rule of c.weekly) {
    record(rule, ["weekdays", "template", "startDate", "endDate"]);
    check(templates.has(rule.template) && Array.isArray(rule.weekdays) && rule.weekdays.length);
    check(rule.weekdays.every(n => Number.isInteger(n) && n >= 0 && n <= 6));
    if (rule.startDate !== undefined) weekday(rule.startDate);
    if (rule.endDate !== undefined) weekday(rule.endDate);
    check(!rule.startDate || !rule.endDate || rule.startDate <= rule.endDate);
  }
  const exceptions = new Map<string, Exception>();
  for (const e of c.exceptions) {
    record(e, ["date", "template", "label", "flags"]);
    weekday(e.date);
    check(!exceptions.has(e.date) && (e.template !== undefined || e.label !== undefined || e.flags !== undefined));
    if (e.template !== undefined) check(templates.has(e.template));
    if (e.label !== undefined) name(e.label);
    if (e.flags !== undefined) flags(e.flags);
    exceptions.set(e.date, e);
  }
  const activities = new Map<string, CalendarDay["activities"]>();
  const ids = new Set<string>();
  for (const event of c.activities) {
    record(event, ["id", "date", "time", "title", "public"]);
    const { id, date, time, title } = event;
    weekday(date); name(id); name(title);
    check(!ids.has(id) && typeof time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(time));
    check(event.public === undefined || typeof event.public === "boolean");
    ids.add(id);
    if (event.public !== true) continue;
    const list = activities.get(date) ?? [];
    list.push({ id, time, title });
    activities.set(date, list);
  }
  for (const list of activities.values()) list.sort((a, b) => a.time.localeCompare(b.time));

  // First matching weekly rule wins. An explicit template replaces it before applying the patch.
  return (date: string): CalendarDay => {
    const day = weekday(date);
    const patch = exceptions.get(date);
    const rule = c.weekly.find(r => r.weekdays.includes(day) && (!r.startDate || r.startDate <= date) && (!r.endDate || date <= r.endDate));
    const t = templates.get(patch?.template ?? rule?.template ?? c.fallback)!;
    return { date, weekday: day, template: t.id, label: patch?.label ?? t.label,
      flags: { ...t.flags, ...patch?.flags }, activities: (activities.get(date) ?? []).map(a => ({ ...a })) };
  };
}

export const calendar: PluginModule = {
  id: "calendar", version: "1.0.0", inject: [WORLD_CLOCK_V1], provides: [WORLD_CALENDAR_V1],
  apply(ctx, config) {
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const on = compile(config);
    const service: WorldCalendarV1 = { on, today: () => on(clock.view().date) };
    ctx.provide(WORLD_CALENDAR_V1, service);
  },
};
