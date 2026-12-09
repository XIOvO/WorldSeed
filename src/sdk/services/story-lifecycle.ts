export const STORY_LIFECYCLE_V1 = "world.story-lifecycle.v1";
export const STORY_OUTCOMES_V1 = "world.story-facts.outcomes.v1";
export const COMMISSION_READY_V1 = "world.story-condition.commission.v1";
export const STORY_LIFECYCLE_INGEST = "story-life.ingest";
export const STORY_LIFECYCLE_TICK = "story-life.tick";
export const STORY_OFFER_READY = "story-life.offer-ready";

export type LifecyclePhase = "pending" | "deferred" | "active" | "invalidated" | "resolved" | "expired" | "historical";
export interface StoryOutcome { key: string; summary: string; evidenceIds: readonly number[]; resolvedAt: string }
export interface StoryLifecycleState {
  phase: LifecyclePhase;
  attempt: number;
  eligible?: boolean;
  offered?: boolean;
  retryAt?: string;
  outcome?: StoryOutcome;
}
export interface StoryLifecycleV1 {
  status(id: string): StoryLifecycleState;
  cursor(): number;
  handles(type: string): boolean;
  due(): string | null;
}
