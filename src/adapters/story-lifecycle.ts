import type { boot } from "../host/boot.ts";
import { STORY_LIFECYCLE_INGEST, STORY_LIFECYCLE_TICK, STORY_LIFECYCLE_V1, type StoryLifecycleV1 } from "../sdk/services/story-lifecycle.ts";

const batchSize = 32;
type Host = Awaited<ReturnType<typeof boot>>;

export function runStoryLifecycle(host: Host, signal: AbortSignal, issueOffers: boolean, scanSources = true) {
  if (signal.aborted) return null;
  const story = host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1);
  if (!story) return null;
  try {
    if (!scanSources && (!issueOffers || !story.due())) return { pending: false, failure: false };
    const history = host.history();
    let revision = history.at(-1)?.sequence ?? 0;
    const batch = [];
    const cursor = story.cursor();
    if (scanSources) {
      for (const { sequence, type, payload } of history) {
        if (sequence <= cursor || !story.handles(type)) continue;
        if (batch.length === batchSize) break;
        batch.push({ sequence, type, payload });
      }
    }
    if (batch.length) {
      const receipt = host.execute({ id: `story-life:ingest:${batch.at(-1)!.sequence}`, type: STORY_LIFECYCLE_INGEST, payload: batch });
      revision = receipt.events.at(-1)!.sequence;
    }
    if (batch.length === batchSize) return { pending: true, failure: false };
    if (issueOffers) {
      for (let budget = 0; budget < batchSize; budget++) {
        const id = story.due();
        if (!id) return { pending: false, failure: false };
        signal.throwIfAborted();
        const receipt = host.execute({ id: `story-life:tick:${id}:${revision}`, type: STORY_LIFECYCLE_TICK, payload: { id } });
        revision = receipt.events.at(-1)!.sequence;
      }
    }
    return { pending: issueOffers && story.due() !== null, failure: false };
  } catch {
    return { pending: true, failure: true };
  }
}
