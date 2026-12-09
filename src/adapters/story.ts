import type { Command, Receipt } from "../sdk/index.ts";
import { STORY_ADVANCE, STORY_V1, type StoryV1 } from "../sdk/services/story.ts";

interface StoryHost {
  service<T>(name: string): T | undefined;
  execute(command: Command): Receipt;
}

/** One bounded batch, with the cursor and all Flags written by the same owner. */
export function runStory(host: StoryHost, signal: AbortSignal) {
  if (signal.aborted) return null;
  const story = host.service<StoryV1>(STORY_V1);
  if (!story) return null;
  try {
    const next = story.nextBatch();
    if (!next) return { processed: 0, pending: false, failure: false };
    signal.throwIfAborted();
    const receipt = host.execute({
      id: `story:batch:${next.number}`, type: STORY_ADVANCE, payload: { batch: next.number },
    });
    return { processed: receipt.events.length, pending: next.remaining, failure: false };
  } catch {
    return { processed: 0, pending: true, failure: true };
  }
}
