import type { Json, WorldProfile } from "../sdk/index.ts";
import { independentActivityNavigation } from "../plugins/navigation/timed.ts";
import { worldSchedule } from "../plugins/schedule/index.ts";

/** Apply to the existing activity-clock campus. Other campus profiles retain their pins. */
export function withWorldSchedule(base: WorldProfile, config: Json): WorldProfile {
  if (!base.plugins.some(p => p.module.id === "navigation" && p.module.version === "3.0.0")) throw Error("schedule_profile_navigation_missing");
  const plugins = base.plugins.map(p => p.module.id === "navigation" ? { ...p, module: independentActivityNavigation } : p);
  return { id: `${base.id}-schedule`, plugins: [...plugins, { module: worldSchedule, config }] };
}

export function scheduledCampus(base: WorldProfile): WorldProfile {
  return withWorldSchedule(base, {
    trips: [{ id: "monitor-library", actor: "班长", from: "教室", to: "图书馆", at: 8 * 3600 + 20 * 60 }],
    notices: [{ id: "reading-room", title: "校园读书会开始", at: 9 * 3600 }],
  });
}
