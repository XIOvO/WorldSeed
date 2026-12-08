import type { WorldProfile } from "../sdk/index.ts";
import { speechDuration } from "../plugins/speech-duration/index.ts";
import { worldClock } from "../plugins/world-clock/index.ts";

/** Explicit new profile pin, no old save migration or second clock owner. */
export function timedWorld(base: WorldProfile, date = "2025-04-08", secondOfDay = 8 * 3600, estimator = speechDuration, charactersPerMinute = 200): WorldProfile {
  const plugins = [...base.plugins];
  const at = plugins.findIndex(p => p.module.id === "day-clock");
  plugins.splice(at < 0 ? 0 : at, at < 0 ? 0 : 1, { module: estimator, config: { charactersPerMinute } }, { module: worldClock, config: { date, secondOfDay } });
  return { id: `${base.id}-timed`, plugins };
}

/** Approximate written Japanese utterance rate; not a mora tokenizer. */
export function timedJapaneseWorld(base: WorldProfile, date = "2025-04-08", secondOfDay = 8 * 3600): WorldProfile {
  const profile = timedWorld(base, date, secondOfDay, speechDuration, 300);
  return { ...profile, id: `${base.id}-timed-ja` };
}
