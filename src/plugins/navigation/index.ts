import { DOMAIN_REGISTRY, domainRegistry, object, string, type PluginModule } from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { OPENING_NAVIGATION_V1 } from "../../sdk/services/opening.ts";
import { PREPARED_REGISTRY } from "../../sdk/services/prepared.ts";
import { mountOpeningPlacement, openingPlacementEvent } from "./opening.ts";

/** Same implementation works in any profile supplying an adjacency map. */
function createNavigation(opening: boolean): PluginModule { return {
  id: "navigation", version: opening ? "1.1.0" : "1.0.0",
  inject: [DOMAIN_REGISTRY, ...(opening ? [PREPARED_REGISTRY] : [])],
  provides: [LOCATION_V1, ...(opening ? [OPENING_NAVIGATION_V1] : [])],
  apply(ctx, config) {
    const setup = object(config);
    const locations = object(setup.locations);
    const start = string(setup.start);
    if (!Object.hasOwn(locations, start)) throw new Error("start_location_unknown");
    for (const exits of Object.values(locations)) {
      if (!Array.isArray(exits) || exits.some(id => typeof id !== "string" || !Object.hasOwn(locations, id))) throw new Error("location_graph_invalid");
    }
    const available = (id: string) => [...(locations[id] as string[])];
    const domain = domainRegistry(ctx).register({ namespace: "move", initial: opening ? { location: start, openingPlaced: false } : { location: start },
      commands: { "move.go": (state, payload) => {
        if (object(state).openingPlaced === false) throw Error("opening_required");
        const from = string(object(state).location);
        const to = string(object(payload).destination);
        if (!available(from).includes(to)) throw new Error("destination_unreachable");
        return [{ type: "move.arrived", payload: { from, to } }];
      } },
      reducers: { "move.arrived": (state, payload) => ({ ...object(state), location: string(object(payload).to) }),
        ...(opening ? { "move.opening-placed": openingPlacementEvent } : {}) },
    });
    ctx.effect(() => domain.dispose);
    if (opening) mountOpeningPlacement(ctx, locations, domain.read);
    const current = () => string(object(domain.read()).location);
    const service: LocationV1 = { current, view: () => ({ location: current(), exits: available(current()) }) };
    ctx.provide(LOCATION_V1, service);
  },
}; }

export const navigation = createNavigation(false);
export const openingNavigation = createNavigation(true);
