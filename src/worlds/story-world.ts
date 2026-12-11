import { object, string, type Json, type WorldProfile } from "../sdk/index.ts";
import type { StoryFactsServiceName, StoryNode } from "../sdk/services/story.ts";
import { OPENING_STORY_FACTS, openingStoryFacts } from "../plugins/opening/story-facts.ts";
import { storyPlugin } from "../plugins/story/index.ts";
import { storyFlags } from "../plugins/story-flags/index.ts";
import { eventTime } from "../plugins/world-clock/event-time.ts";
import { EVENT_TIME_V1 } from "../sdk/services/evidence-events.ts";
import { WORLD_CLOCK_V1 } from "../sdk/services/world-clock.ts";
import type { FlagBinding, FlagDefinition, RuleStoryNode, StoryRules } from "../sdk/services/story-rules.ts";

export function withWorldStory<T extends WorldProfile>(
  base: T, nodes: readonly StoryNode[], facts: readonly StoryFactsServiceName[] = [],
): Omit<T, keyof WorldProfile> & WorldProfile {
  const config = { nodes: structuredClone(nodes), factServices: [...facts] } as unknown as Json;
  return { ...base, id: `${base.id}-story`, plugins: [...base.plugins, { module: storyPlugin(facts), config }] };
}

export function withStoryFlags<T extends WorldProfile>(
  base: T, definitions: readonly FlagDefinition[], bindings: readonly FlagBinding[],
): Omit<T, keyof WorldProfile> & WorldProfile {
  const clock = base.plugins.find(entry => entry.module.provides.includes(WORLD_CLOCK_V1));
  if (!clock) throw Error("story_flags_clock_missing");
  const time = base.plugins.some(entry => entry.module.provides.includes(EVENT_TIME_V1)) ? [] : [{ module: eventTime, config: clock.config }];
  const config = structuredClone({ definitions, bindings }) as unknown as Json;
  return { ...base, id: `${base.id}-flags`, plugins: [...base.plugins, ...time, { module: storyFlags, config }] };
}

export function withStoryRules<T extends WorldProfile>(
  base: T, nodes: readonly RuleStoryNode[], rules: StoryRules, facts: readonly StoryFactsServiceName[] = [],
): Omit<T, keyof WorldProfile> & WorldProfile {
  const config = structuredClone({ nodes, factServices: [...facts], rules }) as unknown as Json;
  return { ...base, id: `${base.id}-story-rules`, plugins: [...base.plugins, { module: storyPlugin(facts, rules), config }] };
}

/** Cold successor of a profile with the separate Story and Lifecycle owners. */
export function withUnifiedStory<T extends WorldProfile>(base: T): Omit<T, keyof WorldProfile> & WorldProfile {
  const owner = base.plugins.find(entry => entry.module.id === "story");
  const oldLifecycle = base.plugins.find(entry => entry.module.id === "story-lifecycle");
  if (!owner || !oldLifecycle) throw Error("unified_story_profile_invalid");
  const settings = object(owner.config), readiness = string(object(oldLifecycle.config).readiness);
  const facts = settings.factServices as StoryFactsServiceName[];
  const rules = settings.rules as StoryRules | undefined;
  return { ...base, id: `${base.id}-unified-story`, plugins: base.plugins.filter(entry => entry !== oldLifecycle).map(entry =>
    entry === owner ? { module: storyPlugin(facts, rules, readiness), config: { ...settings, lifecycle: oldLifecycle.config } } : entry,
  ) };
}

export const campusStoryNodes: readonly StoryNode[] = [
  {
    id: "club-room-opens", opens: "2025-04-08T09:00:00", closes: "2025-04-08T09:15:00",
    history: { service: OPENING_STORY_FACTS, id: "room-opened" },
  },
  {
    id: "first-commission-arrives", opens: "2025-04-08T09:10:00", after: ["club-room-opens"],
  },
  { id: "campus-reading-event", opens: "2025-04-08T10:00:00", closes: "2025-04-08T10:30:00" },
];

export function withCampusStory<T extends WorldProfile>(base: T): Omit<T, keyof WorldProfile> & WorldProfile {
  const options = { ...base, plugins: [...base.plugins, {
    module: openingStoryFacts, config: { "room-opened": { at: "2025-04-08T09:00:00" } },
  }] };
  return withWorldStory(options, campusStoryNodes, [OPENING_STORY_FACTS]);
}
