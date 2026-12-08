import { DOMAIN_REGISTRY, domainRegistry, object, type PluginModule } from "../../sdk/index.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../../sdk/services/day-clock.ts";

/** Minimal logical day boundary; no wall clock, calendar, or automatic turn duration. */
export const dayClock: PluginModule = {
  id: "day-clock", version: "1.0.0", inject: [DOMAIN_REGISTRY], provides: [DAY_CLOCK_V1],
  apply(ctx, config) {
    if (config !== null) throw Error("day_clock_config_invalid");
    const day = (s: ReturnType<typeof object>): number => {
      if (typeof s.day !== "number" || !Number.isSafeInteger(s.day) || s.day < 1) throw Error("day_clock_invalid");
      return s.day;
    };
    const domain = domainRegistry(ctx).register({
      namespace: "clock", initial: { day: 1 },
      commands: { "clock.next-day": (s, p) => {
        const from = day(object(s));
        if (p !== null || from >= Number.MAX_SAFE_INTEGER) throw Error("day_clock_invalid");
        return [{ type: "clock.day-ended", payload: { day: from } }];
      } },
      reducers: { "clock.day-ended": (s, p) => {
        const from = day(object(s));
        if (day(object(p)) !== from) throw Error("day_clock_invalid");
        return { day: from + 1 };
      } },
    });
    ctx.effect(() => domain.dispose);
    ctx.provide(DAY_CLOCK_V1, { day: () => day(object(domain.read())) } satisfies DayClockV1);
  },
};
