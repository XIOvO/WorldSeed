import type { LifecyclePhase, StoryLifecycleState, StoryOutcome } from "./story-lifecycle.ts";
import type { StoryPhase } from "./story.ts";

export const STORY_LIFECYCLE_LOOKUP_V1 = "world.story-lifecycle-lookup.v1";

/** Read-only lookup with null for nodes outside the lifecycle catalog. */
export interface StoryLifecycleLookupV1 {
  find(id: string): StoryLifecycleState | null;
}

/** Internal application projection. Apply audience policy before publishing. */
export interface StoryNodeView {
  id: string;
  /** The Story phase. Completed here refers to a configured Story completion fact. */
  eligibility: StoryPhase | "pending";
  lifecycle: LifecyclePhase | null;
  outcome?: StoryOutcome;
}
