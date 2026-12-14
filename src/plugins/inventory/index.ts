import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { TRAVEL_V1, type TravelV1 } from "../../sdk/services/timed-action.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { INVENTORY_V1, type InventoryV1, type ItemCue, type ItemPosition, type ItemView } from "../../sdk/services/inventory.ts";
import { check, compile, fields, identifier, label, type Item } from "./config.ts";

const player = "玩家";
const hand = (id: string): ItemPosition => ({ kind: "actor", id });
type Change = Pick<Item, "owner" | "at" | "quantity"> & { discovery?: { name: string; template?: string } };
type State = { revision: number; changes: Record<string, Change> };

// The catalog lives in the profile. Persist only touched entries, including zero quantities.
function resolve({ seeds, discovered }: ReturnType<typeof compile>, state: State) {
  const items = new Map(seeds);
  for (const [id, change] of Object.entries(state.changes)) {
    const { discovery, ...position } = change;
    const base = discovery ? discovered(id, discovery.name, discovery.template) : seeds.get(id);
    check(base, "inventory_unknown_instance");
    items.set(id, { ...base, ...position });
  }
  return items;
}

function root(item: Item, items: Map<string, Item>) {
  return item.at.kind === "container" ? items.get(item.at.id)!.at : item.at;
}

function reduce(state: Json, payload: Json): Json {
  const previous = state as State;
  const { id, change } = object(payload);
  identifier(id);
  return { revision: previous.revision + 1, changes: { ...previous.changes, [id]: change } };
}

export const inventory: PluginModule = {
  id: "inventory", version: "1.0.0",
  inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, LOCATION_V1, TRAVEL_V1], provides: [INVENTORY_V1],
  apply(ctx, config) {
    const catalog = compile(config);
    const loc = ctx.get(LOCATION_V1) as LocationV1;
    const travel = ctx.get(TRAVEL_V1) as TravelV1;
    const here = () => {
      check(!travel.route(), "inventory_in_transit");
      return loc.current();
    };
    function perform(state: Json, input: Json, discovery?: Change["discovery"]) {
      const location = here();
      const items = resolve(catalog, state as State);
      const { action, id, target } = fields(input, ["action", "id", "target"]);
      identifier(id);
      const before = items.get(id);
      const change = (owner: string | null, at: ItemPosition, quantity: number) => {
        const next: Change = { owner, at, quantity };
        const definition = discovery ?? (state as State).changes[id]?.discovery;
        if (definition) next.discovery = definition;
        return [{ type: "items.changed", payload: { id, action, location, previous: before?.at ?? null, change: next } }];
      };
      if (discovery) {
        check(!before, "item_already_known");
        catalog.discovered(id, discovery.name, discovery.template);
        return change(player, hand(player), 1);
      }
      check(before && before.quantity > 0, "item_unavailable");
      check(before.portable, "item_fixed");
      const { owner, at, quantity } = before;
      const pos = root(before, items);
      const held = pos.kind === "actor" && pos.id === player;
      const local = pos.kind === "place" && pos.id === location;
      const present = (who: string) => who !== player && travel.visible().includes(who);
      const needsTarget = action === "pack" || action === "give" || action === "gift";
      if (needsTarget) label(target);
      else check(target === undefined);
      switch (action) {
        case "take":
          check(local || (held && at.kind === "container"), "item_unavailable");
          return change(owner ?? player, hand(player), quantity);
        case "borrow":
          check(before.offered && at.kind === "actor" && at.id === owner && present(at.id), "item_not_offered");
          return change(owner, hand(player), quantity);
        case "return":
          if (owner === player && at.kind === "actor" && present(at.id)) return change(owner, hand(player), quantity);
          check(held && owner && present(owner), "item_owner_absent");
          return change(owner, hand(owner), quantity);
        case "drop":
          check(held, "item_not_carried");
          return change(owner, { kind: "place", id: location }, quantity);
        case "pack": {
          check(held && !before.container && typeof target === "string", "item_pack_invalid");
          const box = items.get(target);
          check(box?.container && (box.at.kind === "actor" ? box.at.id === player : box.at.id === location), "container_unavailable");
          check(at.kind !== "container" || at.id !== target, "item_already_packed");
          return change(owner, { kind: "container", id: target }, quantity);
        }
        case "give":
        case "gift":
          check(held && typeof target === "string" && present(target), "item_handoff_invalid");
          const fullGift = action === "gift" && before.container && Array.from(items.values()).some(i =>
            i.quantity && i.at.kind === "container" && i.at.id === id);
          check(owner === player && !fullGift,
            "item_handoff_invalid");
          return change(action === "gift" ? target : owner, hand(target), quantity);
        case "consume":
          check(held && before.consumable && owner === player, "item_not_consumable");
          return change(owner, at, quantity - 1);
        default: throw Error("item_action_invalid");
      }
    }
    const domain = domainRegistry(ctx).register({ namespace: "items", initial: { revision: 0, changes: {} },
      commands: { "items.act": (state, input) => perform(state, input) }, reducers: { "items.changed": reduce } });
    ctx.effect(() => domain.dispose);
    // Only the caller binds the stable source id. A proposal cannot set owner, quantity or location.
    const release = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register("items.discover", (s, request, candidate) => {
      const { id, location, template } = fields(request, ["id", "location", "template"]);
      if (template !== undefined) identifier(template);
      check(location === here(), "item_wrong_location");
      const { name } = fields(candidate, ["name"]);
      label(name);
      return perform(s, { action: "discover", id }, { name, ...(template !== undefined ? { template } : {}) });
    });
    ctx.effect(() => release);
    const service: InventoryV1 = {
      view() {
        const location = here(), visible = travel.visible();
        const items = resolve(catalog, domain.read() as State);
        const carried: ItemView[] = [], nearby: ItemView[] = [], offers: ItemView[] = [], lent: ItemView[] = [];
        for (const item of items.values()) {
          if (!item.quantity) continue;
          const pos = root(item, items);
          const holder = pos.kind === "actor" ? pos.id : null;
          const { offered, ...entry } = item;
          const view = { ...entry, holder };
          if (holder === player) carried.push(view);
          else if (pos.kind === "place" && pos.id === location) nearby.push(view);
          else if (holder && visible.includes(holder) && item.at.kind === "actor") {
            if (offered && holder === item.owner) offers.push(view);
            if (item.owner === player) lent.push(view);
          }
        }
        return structuredClone({ location, carried, nearby, offers, lent });
      },
      cues(actor, location) {
        const state = domain.read() as State;
        const items: ItemCue[] = [];
        if (!travel.route() && loc.current() === location && travel.visible().includes(actor)) {
          for (const item of resolve(catalog, state).values()) {
            const { at, name, quantity } = item;
            if (!quantity) continue;
            if (at.kind === "actor" && at.id === actor) items.push({ name, quantity, scope: "self" });
            if (at.kind === "place" && at.id === location) items.push({ name, quantity, scope: "scene" });
          }
        }
        return { revision: state.revision, items };
      },
    };
    ctx.provide(INVENTORY_V1, service);
  },
};
