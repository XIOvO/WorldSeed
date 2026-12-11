import { STORY_LIFECYCLE_LOOKUP_V1, type StoryLifecycleLookupV1, type StoryNodeView } from "../sdk/services/story-node-view.ts";
import { STORY_V1, type StoryV1 } from "../sdk/services/story.ts";

interface StoryQueryHost {
  service<T>(name: string): T | undefined;
}

export function createStoryNodeQuery(host: StoryQueryHost) {
  const story = host.service<StoryV1>(STORY_V1);
  if (!story) return undefined;
  const lifecycle = host.service<StoryLifecycleLookupV1>(STORY_LIFECYCLE_LOOKUP_V1);
  return (id: string): StoryNodeView => {
    const eligibility = story.status(id)?.phase ?? "pending";
    const progress = lifecycle?.find(id);
    return {
      id, eligibility, lifecycle: progress?.phase ?? null,
      ...(progress?.outcome ? { outcome: progress.outcome } : {}),
    };
  };
}
