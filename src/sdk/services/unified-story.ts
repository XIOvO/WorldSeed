import type { LifecyclePhase, StoryOutcome } from "./story-lifecycle.ts";

export const UNIFIED_STORY_V1 = "world.unified-story.v1";
export const UNIFIED_STORY_INGEST = "story.ingest-lifecycle";
export const UNIFIED_STORY_TICK = "story.tick-lifecycle";
export const UNIFIED_STORY_OFFER_READY = "story.offer-ready";

export interface StoryNodeState {
  phase: LifecyclePhase;
  triggeredAt?: string;
  historicalAt?: string;
  startedAt?: string;
  endedAt?: string;
  progress?: { attempt: number; offered?: boolean; retryAt?: string };
  outcome?: StoryOutcome;
}

export interface UnifiedStoryV1 {
  status(id: string): StoryNodeState;
}
