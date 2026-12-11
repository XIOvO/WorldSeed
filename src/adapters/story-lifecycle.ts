import type { boot } from "../host/boot.ts";
import { STORY_LIFECYCLE_INGEST, STORY_LIFECYCLE_TICK, STORY_LIFECYCLE_V1, type StoryLifecycleV1 } from "../sdk/services/story-lifecycle.ts";
import { UNIFIED_STORY_INGEST, UNIFIED_STORY_TICK, UNIFIED_STORY_V1 } from "../sdk/services/unified-story.ts";

const batchSize = 32;
type Host = Awaited<ReturnType<typeof boot>>;

export function runStoryLifecycle(host: Host, signal: AbortSignal, issueOffers: boolean, scanSources = true) {
  if (signal.aborted) return null;
  const story = host.service<StoryLifecycleV1>(STORY_LIFECYCLE_V1);
  if (!story) return null;
  const unified = Boolean(host.service(UNIFIED_STORY_V1));
  const prefix = unified ? "unified-story" : "story-life";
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
      const receipt = host.execute({ id: `${prefix}:ingest:${batch.at(-1)!.sequence}`, type: unified ? UNIFIED_STORY_INGEST : STORY_LIFECYCLE_INGEST, payload: batch });
      revision = receipt.events.at(-1)!.sequence;
    }
    if (batch.length === batchSize) return { pending: true, failure: false };
    if (issueOffers) {
      for (let budget = 0; budget < batchSize; budget++) {
        const id = story.due();
        if (!id) return { pending: false, failure: false };
        signal.throwIfAborted();
        const receipt = host.execute({ id: `${prefix}:tick:${id}:${revision}`, type: unified ? UNIFIED_STORY_TICK : STORY_LIFECYCLE_TICK, payload: { id } });
        revision = receipt.events.at(-1)!.sequence;
      }
    }
    return { pending: issueOffers && story.due() !== null, failure: false };
  } catch {
    return { pending: true, failure: true };
  }
}
