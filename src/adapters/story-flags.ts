import type { Command, Event, Receipt } from "../sdk/index.ts";
import { EVENT_TIME_V1, type EventTimeV1 } from "../sdk/services/evidence-events.ts";
import { STORY_FLAGS_INGEST, STORY_FLAGS_V1, type StoryFlagsV1 } from "../sdk/services/story-rules.ts";

type Host = { history(): Event[]; service<T>(name: string): T | undefined; execute(command: Command): Receipt };
const limit = 32;

export function hasUnprocessedFlagSources(flags: StoryFlagsV1, history: readonly Event[]) {
  const cursor = flags.cursor();
  for (let index = history.length - 1; index >= 0 && history[index].sequence > cursor; index--) {
    if (flags.handles(history[index].type)) return true;
  }
  return false;
}

/** Trusted replay of the committed log, with one cursor for all configured sources. */
export function runStoryFlags(host: Host, signal: AbortSignal) {
  if (signal.aborted) return null;
  const flags = host.service<StoryFlagsV1>(STORY_FLAGS_V1);
  if (!flags) return null;
  try {
    const history = host.history(), cursor = flags.cursor();
    const due = history.filter(event => event.sequence > cursor && flags.handles(event.type));
    if (!due.length) return { processed: 0, pending: false, failure: false };
    const timeline = host.service<EventTimeV1>(EVENT_TIME_V1)?.timeline(history);
    const batch = due.slice(0, limit).map(({ sequence, type, payload }) => {
      const stamp = timeline?.get(sequence);
      if (!stamp) throw Error("story_flag_source_time_missing");
      return { sequence, type, payload, at: `${stamp.date}T${stamp.time}` };
    });
    signal.throwIfAborted();
    host.execute({ id: `flags:${cursor}:${batch.at(-1)!.sequence}`, type: STORY_FLAGS_INGEST, payload: batch });
    return { processed: batch.length, pending: due.length > batch.length, failure: false };
  } catch {
    return { processed: 0, pending: true, failure: true };
  }
}
