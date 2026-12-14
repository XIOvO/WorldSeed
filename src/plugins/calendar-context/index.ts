import type { PluginModule } from "../../sdk/index.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import { WORLD_CALENDAR_V1, CALENDAR_CONTEXT_V1, type WorldCalendarV1 } from "../../sdk/services/calendar.ts";

export const calendarContext: PluginModule = {
  id: "calendar-context", version: "1.0.0", inject: [WORLD_CALENDAR_V1], provides: [CALENDAR_CONTEXT_V1],
  apply(ctx) {
    const calendar = ctx.get(WORLD_CALENDAR_V1) as WorldCalendarV1;
    const source: ContextSourceV1 = {
      read(query) {
        if (query.scope !== "public") return [];
        const day = calendar.today();
        let text = day.date + " 周" + "日一二三四五六"[day.weekday] + " " + day.label;
        for (const event of day.activities.slice(0, 2)) {
          const plan = "，计划 " + event.time + " " + event.title;
          if (text.length + plan.length > 160) break;
          text += plan;
        }
        return [{ id: "today", revision: day.date, audience: { kind: "public" }, stability: "dynamic",
          priority: 35, required: false, text }];
      },
    };
    ctx.provide(CALENDAR_CONTEXT_V1, source);
  },
};
