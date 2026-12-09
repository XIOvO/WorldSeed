export const STORY_V1 = "world.story.v1";
export const STORY_ADVANCE = "story.advance";
export type StoryFactsServiceName = `world.story-facts.${string}.v1`;

/** A monotonic, committed fact. Timestamp uses the world's in-game calendar. */
export interface StoryFactsV1 {
  occurredAt(id: string): string | null;
}

export interface StoryFactRef { service: StoryFactsServiceName; id: string }
export interface StoryNode {
  id: string;
  opens: string;
  closes?: string;
  openingAnswers?: Record<string, string>;
  after?: readonly string[];
  requires?: readonly StoryFactRef[];
  history?: StoryFactRef;
  completion?: StoryFactRef;
}

export type StoryPhase = "historical" | "triggered" | "completed" | "expired";
export interface StoryProgress { id: string; phase: StoryPhase; at: string; triggeredAt?: string }

/** Read-only, trusted application view. A null status means the node is still pending. */
export interface StoryV1 {
  status(id: string): StoryProgress | null;
  nextBatch(): { number: number; count: number; remaining: boolean } | null;
}

/** UTC-shaped game date, with no real-time or local timezone dependency. */
export function parseStoryTime(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)) throw Error("story_time_invalid");
  const point = Date.parse(value + "Z");
  if (!Number.isFinite(point) || new Date(point).toISOString().slice(0, 19) !== value) throw Error("story_time_invalid");
  return point;
}
