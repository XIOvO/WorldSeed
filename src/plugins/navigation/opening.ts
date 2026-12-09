import { object, type Json, type PluginModule } from "../../sdk/index.ts";
import { OPENING_NAVIGATION_V1, OPENING_PLACE, type OpeningNavigationV1 } from "../../sdk/services/opening.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";

export function openingPlacementEvent(state: Json, payload: Json): Json {
  return { ...object(state), location: object(payload).location, openingPlaced: true };
}

export function mountOpeningPlacement(
  ctx: Parameters<PluginModule["apply"]>[0],
  locations: Record<string, Json>,
  read: () => Json,
) {
  const hasLocation = (id: string) => Object.hasOwn(locations, id);
  const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(OPENING_PLACE, (state, payload, candidate) => {
    const location = object(payload).location;
    if (candidate !== null || typeof location !== "string" || !hasLocation(location)) throw Error("opening_location_invalid");
    if (object(state).openingPlaced !== false) throw Error("opening_location_already_set");
    return [{ type: "move.opening-placed", payload: { location } }];
  });
  ctx.effect(() => dispose);
  ctx.provide(OPENING_NAVIGATION_V1, {
    hasLocation,
    placedAt() { const state = object(read()); return state.openingPlaced === true ? String(state.location) : null; },
  } satisfies OpeningNavigationV1);
}
