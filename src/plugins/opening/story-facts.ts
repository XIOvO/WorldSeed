import { object, string, type PluginModule } from "../../sdk/index.ts";
import { OPENING_V1, type OpeningV1 } from "../../sdk/services/opening.ts";
import { parseStoryTime, type StoryFactsV1 } from "../../sdk/services/story.ts";

export const OPENING_STORY_FACTS = "world.story-facts.opening.v1";

/** Facts expressly supplied by authored opening history for the selected worldline. */
export const openingStoryFacts: PluginModule = {
  id: "opening-story-facts", version: "1.0.0", inject: [OPENING_V1], provides: [OPENING_STORY_FACTS],
  apply(ctx, config) {
    const opening = ctx.get(OPENING_V1) as OpeningV1;
    const fields = new Map(opening.form().fields.map(field => [field.id, field]));
    const authored = new Map(Object.entries(object(config)).map(([key, value]) => {
      const row = object(value), at = string(row.at), when = Object.entries(object(row.when ?? {}));
      const time = parseStoryTime(at);
      if (when.some(([id, answer]) => {
        const field = fields.get(id);
        return !field || typeof answer !== "string" || (field.kind === "choice" && !field.options.some(option => option.id === answer));
      })) throw Error("opening_story_facts_invalid");
      return [key, { at, time, when }] as const;
    }));
    ctx.provide(OPENING_STORY_FACTS, {
      occurredAt(id) {
        const start = opening.current(), fact = authored.get(id);
        if (!start || !fact || fact.time > parseStoryTime(`${start.date}T${start.time}`) ||
            fact.when.some(([key, answer]) => !Object.hasOwn(start.answers, key) || start.answers[key] !== answer)) return null;
        return fact.at;
      },
    } satisfies StoryFactsV1);
  },
};
