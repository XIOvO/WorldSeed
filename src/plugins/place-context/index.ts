import type { PluginModule } from "../../sdk/index.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import { TRAVEL_V1, type TravelV1 } from "../../sdk/services/timed-action.ts";
import { PASSAGES_V1, PLACE_CONTEXT_V1, type PassagesV1 } from "../../sdk/services/places.ts";

export const placeContext: PluginModule = {
  id: "place-context", version: "1.0.0", inject: [PASSAGES_V1, TRAVEL_V1], provides: [PLACE_CONTEXT_V1],
  apply(ctx) {
    const navigation = ctx.get(PASSAGES_V1) as PassagesV1;
    const travel = ctx.get(TRAVEL_V1) as TravelV1;
    const source: ContextSourceV1 = {
      read(query) {
        if (query.scope !== "actor" || !query.visibleCharacterIds.includes(query.actorId)) return [];
        const here = navigation.current();
        if (!here || query.location !== here.id || !travel.visible().includes(query.actorId)) return [];
        const status = here.status === "open" ? "开放中" : "非常规开放时段";
        return [{ id: "here", revision: [here.id, here.date, here.status].join("/"),
          audience: { kind: "actor", actorId: query.actorId }, stability: "dynamic", priority: 40,
          required: false, text: here.zone + "，" + status + "。" + here.description }];
      },
    };
    ctx.provide(PLACE_CONTEXT_V1, source);
  },
};
