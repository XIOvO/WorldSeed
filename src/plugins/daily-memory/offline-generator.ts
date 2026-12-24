import type { PluginModule } from "../../sdk/index.ts";
import { DAILY_GENERATOR_V3, type EventDailyBrief, type EventDailyGenerator } from "../../sdk/services/event-consumers.ts";

function summarizeRecord(rec: EventDailyBrief["evidence"][number]): string {
  const place = rec.location ? `在${rec.location}` : "";
  if (rec.sourceType === "talk.spoke") {
    const p = rec.payload as { player?: unknown };
    const said = typeof p?.player === "string" ? p.player.slice(0, 36) : "";
    return `${place}与玩家交谈（${said}）`.trim();
  }
  if (rec.sourceType === "phone.posted") {
    const p = rec.payload as { text?: unknown };
    return `在 LINE 上交流（${typeof p?.text === "string" ? p.text.slice(0, 32) : ""}）`;
  }
  if (rec.sourceType === "navigation.invite") {
    return `${place}与玩家同行`.trim();
  }
  if (rec.sourceType === "items.act") {
    return `${place}发生了物品往来`.trim();
  }
  if (rec.sourceType === "wsp.chosen") {
    return `${place}共同处理了委托选择`.trim();
  }
  return `${place}发生过一次互动`.trim();
}

export const offlineDailyGenerator: PluginModule = {
  id: "daily-memory-offline-generator",
  version: "1.0.0",
  inject: [],
  provides: [DAILY_GENERATOR_V3],
  apply(ctx) {
    ctx.provide(DAILY_GENERATOR_V3, {
      fits(brief: EventDailyBrief) {
        return brief.evidence.length <= 64;
      },
      async generate(brief: EventDailyBrief) {
        if (!brief.evidence.length) return { entries: [], summary: "" };
        const entries = brief.evidence.slice(0, 6).map(rec => ({
          content: summarizeRecord(rec),
          importance: rec.sourceType === "wsp.chosen" || rec.sourceType === "navigation.invite" ? 0.8 : 0.6,
          emotions: ["平静"],
          cues: rec.location ? [rec.location] : ["日常"],
          evidenceIds: [rec.id],
        }));
        const summary = `第${brief.day}天：${entries.map(e => e.content).slice(0, 3).join("；")}。`.slice(0, 200);
        return { entries, summary };
      },
    } satisfies EventDailyGenerator);
  },
};
