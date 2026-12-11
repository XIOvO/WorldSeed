import { object, string, type PluginModule } from "../../sdk/index.ts";
import type { OpportunityProviderV1 } from "../../sdk/services/gm.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { parseStoryTime } from "../../sdk/services/story.ts";
import { STORY_LIFECYCLE_V1, STORY_OFFER_READY, type StoryLifecycleV1 } from "../../sdk/services/story-lifecycle.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { UNIFIED_STORY_OFFER_READY } from "../../sdk/services/unified-story.ts";
import { OPEN_SCHOOL_SUPPORT } from "./index.ts";

export const SCHOOL_SUPPORT_OPPORTUNITY = "world.opportunity.school-support.v1";

export const schoolSupportOpportunity: PluginModule = {
  id: "school-support-opportunity", version: "1.0.0",
  inject: [STORY_LIFECYCLE_V1, WORLD_CLOCK_V1, LOCATION_V1], provides: [SCHOOL_SUPPORT_OPPORTUNITY],
  apply(ctx, config) {
    const row = object(config), node = string(row.node), scene = string(row.scene);
    const story = ctx.get(STORY_LIFECYCLE_V1) as StoryLifecycleV1;
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const location = ctx.get(LOCATION_V1) as LocationV1;
    story.status(node);
    ctx.provide(SCHOOL_SUPPORT_OPPORTUNITY, {
      eventTypes: [STORY_OFFER_READY, UNIFIED_STORY_OFFER_READY], command: OPEN_SCHOOL_SUPPORT,
      collect({ event, now }) {
        const { id, deadline } = object(event.payload);
        if (id !== node) return [];
        const state = story.status(node);
        if (!state.offered) return [];
        const { date, time } = clock.view();
        const duration = (parseStoryTime(string(deadline)) - parseStoryTime(`${date}T${time}`)) / 1000;
        if (duration <= 0) return [];
        return [{ id: `${node}:${event.sequence}`, opens: now, expires: now + duration, priority: 10, scope: "foreground",
          payload: { id: node, attempt: state.attempt } }];
      },
      async decide() {
        if (!story.status(node).offered) return { kind: "decline" };
        if (location.current() !== scene) throw Error("school_support_scene_unavailable");
        return { kind: "complete", candidate: null };
      },
    } satisfies OpportunityProviderV1);
  },
};
