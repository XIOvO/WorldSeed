import { object, string, type PluginModule } from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import type { StoryConditionV1 } from "../../sdk/services/story-rules.ts";

export const LOCATION_STORY_CONDITION = "world.story-condition.location.v1";

/** The world names the conditions; navigation owns the live location being queried. */
export const storyLocationConditions: PluginModule = {
  id: "story-location-conditions", version: "1.0.0", inject: [LOCATION_V1], provides: [LOCATION_STORY_CONDITION],
  apply(ctx, config) {
    const map = ctx.get(LOCATION_V1) as LocationV1;
    const locations = new Map(Object.entries(object(config)).map(([id, location]) => [id, string(location)]));
    ctx.provide(LOCATION_STORY_CONDITION, {
      matches(id) {
        const location = locations.get(id);
        if (!location) throw Error("story_location_condition_unknown");
        return map.current() === location;
      },
    } satisfies StoryConditionV1);
  },
};
