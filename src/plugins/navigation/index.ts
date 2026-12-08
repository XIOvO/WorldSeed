import { DOMAIN_REGISTRY, domainRegistry, object, string, type PluginModule } from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";

/** Same implementation works in any profile supplying an adjacency map. */
export const navigation: PluginModule = {
  id: "navigation", version: "1.0.0", inject: [DOMAIN_REGISTRY], provides: [LOCATION_V1],
  apply(ctx, config) {
    const setup = object(config);
    const locations = object(setup.locations);
    const start = string(setup.start);
    if (!Object.hasOwn(locations, start)) throw new Error("start_location_unknown");
    for (const exits of Object.values(locations)) {
      if (!Array.isArray(exits) || exits.some(id => typeof id !== "string" || !Object.hasOwn(locations, id))) throw new Error("location_graph_invalid");
    }
    const available = (id: string) => [...(locations[id] as string[])];
    const domain = domainRegistry(ctx).register({ namespace: "move", initial: { location: start },
      commands: { "move.go": (state, payload) => {
        const from = string(object(state).location);
        const to = string(object(payload).destination);
        if (!available(from).includes(to)) throw new Error("destination_unreachable");
        return [{ type: "move.arrived", payload: { from, to } }];
      } },
      reducers: { "move.arrived": (_state, payload) => ({ location: string(object(payload).to) }) },
    });
    ctx.effect(() => domain.dispose);
    const current = () => string(object(domain.read()).location);
    const service: LocationV1 = { current, view: () => ({ location: current(), exits: available(current()) }) };
    ctx.provide(LOCATION_V1, service);
  },
};
