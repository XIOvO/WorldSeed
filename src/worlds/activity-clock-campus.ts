import type {WorldProfile} from "../sdk/index.ts";
import {activityClock} from "../plugins/world-clock/index.ts";
import {activityNavigation} from "../plugins/navigation/timed.ts";

/** Explicit cold selection; all other plugins and world content retain their prior pins. */
export function activityClockWorld(base:WorldProfile):WorldProfile{
  const clock=base.plugins.find(p=>p.module.id==="day-clock"&&p.module.version==="3.0.0"),navigation=base.plugins.find(p=>p.module.id==="navigation"&&p.module.version==="2.0.0");
  if(!clock||!navigation)throw Error("activity_clock_profile_invalid");
  return {id:`${base.id}-activity-clock`,plugins:base.plugins.map(p=>p===clock?{...p,module:activityClock}:p===navigation?{...p,module:activityNavigation}:p)};
}
