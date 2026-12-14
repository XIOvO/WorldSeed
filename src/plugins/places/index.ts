import { object, type Json, type PluginModule } from "../../sdk/index.ts";
import { WORLD_CALENDAR_V1, type WorldCalendarV1 } from "../../sdk/services/calendar.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { PLACES_V1, type PlacesV1 } from "../../sdk/services/places.ts";

type Settings = {
  zone: string;
  description: string;
  hours: string;
  requires?: string;
  special?: { flag: string; hours: string };
};
export type PlaceConfig = {
  templates: Record<string, Settings>;
  places: Record<string, Partial<Settings> & { template: string; exitTo?: string }>;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw Error("place_config_invalid");
}
function fields(value: Json, allowed: string[]) {
  const row = object(value);
  check(Object.keys(row).every(k => allowed.includes(k)));
  return row;
}
function text(value: unknown, limit = 48): asserts value is string {
  check(typeof value === "string" && value.length > 0 && value.trim() === value && value.length <= limit && !/[\x00-\x1f]/.test(value));
}
function flag(value: unknown): asserts value is string {
  check(typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(value));
}
function hours(value: unknown): asserts value is string {
  check(typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d-(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(value)
    && value.slice(0, 5) < value.slice(6));
}
const settings = ["zone", "description", "hours", "requires", "special"];
function validate(row: Record<string, Json>): Settings {
  text(row.zone); text(row.description, 96); hours(row.hours);
  const result: Settings = { zone: row.zone, description: row.description, hours: row.hours };
  if (row.requires !== undefined) { flag(row.requires); result.requires = row.requires; }
  if (row.special !== undefined) {
    const special = fields(row.special, ["flag", "hours"]);
    flag(special.flag); hours(special.hours);
    result.special = { flag: special.flag, hours: special.hours };
  }
  return result;
}

function compile(config: Json) {
  const raw = fields(config, ["templates", "places"]);
  const templates = new Map<string, Settings>();
  for (const [key, value] of Object.entries(object(raw.templates))) {
    text(key);
    templates.set(key, validate(fields(value, settings)));
  }
  const places = new Map<string, Settings & { exitTo: string | null }>();
  for (const [id, value] of Object.entries(object(raw.places))) {
    text(id);
    const row = fields(value, [...settings, "template", "exitTo"]);
    text(row.template);
    const base = templates.get(row.template);
    check(base);
    if (row.exitTo !== undefined) text(row.exitTo);
    places.set(id, { ...validate({ ...base, ...row }), exitTo: row.exitTo ?? null });
  }
  check(places.size);
  // Every restricted place needs a finite outward path to an unrestricted location.
  for (const id of places.keys()) {
    const seen = new Set<string>();
    let cursor = id;
    for (;;) {
      const place = places.get(cursor);
      check(place && !seen.has(cursor));
      seen.add(cursor);
      if (!place.exitTo) {
        check(!place.requires && !place.special && place.hours === "00:00-24:00");
        break;
      }
      cursor = place.exitTo;
    }
  }
  return places;
}

export const places: PluginModule = {
  id: "places", version: "1.0.0", inject: [WORLD_CLOCK_V1, WORLD_CALENDAR_V1], provides: [PLACES_V1],
  apply(ctx, config) {
    const entries = compile(config);
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const calendar = ctx.get(WORLD_CALENDAR_V1) as WorldCalendarV1;
    const service: PlacesV1 = {
      exitOf(id) {
        const place = entries.get(id);
        if (!place) throw Error("place_unknown");
        return place.exitTo;
      },
      at(id, afterSeconds = 0) {
        const place = entries.get(id);
        if (!place) throw Error("place_unknown");
        if (!Number.isSafeInteger(afterSeconds) || afterSeconds < 0 || afterSeconds > 86400) throw Error("place_offset_invalid");
        const now = clock.view();
        const iso = new Date(Date.parse(now.date + "T" + now.time + "Z") + afterSeconds * 1000).toISOString();
        if (iso.startsWith("+")) throw Error("place_date_invalid");
        const date = iso.slice(0, 10), time = iso.slice(11, 19);
        const { flags } = calendar.on(date);
        const { zone, description, requires, special } = place;
        const view = { id, zone, description, date, time };
        if (requires && flags[requires] !== true) return { ...view, hours: null, status: "closed-day" };
        const hours = special && flags[special.flag] === true ? special.hours : place.hours;
        const minute = time.slice(0, 5);
        const open = minute >= hours.slice(0, 5) && minute < hours.slice(6);
        return { ...view, hours, status: open ? "open" : "outside-hours" };
      },
    };
    ctx.provide(PLACES_V1, service);
  },
};
