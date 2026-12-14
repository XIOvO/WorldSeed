import { object, type Json } from "../../sdk/index.ts";
import type { ItemPosition, ItemView } from "../../sdk/services/inventory.ts";

type Template = {
  name: string;
  container?: boolean;
  consumable?: boolean;
  portable?: boolean;
  traits?: ItemView["traits"];
};
type Seed = {
  id: string;
  template: string;
  name?: string;
  traits?: ItemView["traits"];
  owner: string | null;
  at: ItemPosition;
  quantity?: number;
  offered?: boolean;
};
export type InventoryConfig = { templates: Record<string, Template>; items: Seed[] };
export type Item = Omit<ItemView, "holder"> & { offered: boolean };

export function check(ok: unknown, message = "inventory_invalid"): asserts ok {
  if (!ok) throw Error(message);
}
export function fields(raw: Json, allowed: string[]) {
  const value = object(raw);
  check(Object.keys(value).every(k => allowed.includes(k)));
  return value;
}
export function label(s: unknown, max = 48): asserts s is string {
  check(typeof s === "string" && s.length > 0 && s.trim() === s && s.length <= max && !/[\x00-\x1f]/.test(s));
}
export function identifier(s: unknown): asserts s is string {
  label(s, 64);
  check(/^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u.test(s));
}
function traits(raw: Json | undefined) {
  if (raw === undefined) return;
  for (const [key, value] of Object.entries(object(raw))) {
    identifier(key);
    if (typeof value === "string") label(value, 200);
    else check(typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)));
  }
}

export function compile(config: Json) {
  const raw = fields(config, ["templates", "items"]);
  const templates = new Map<string, Template>();
  for (const [key, value] of Object.entries(object(raw.templates))) {
    identifier(key);
    const t = fields(value, ["name", "traits", "container", "consumable", "portable"]);
    label(t.name); traits(t.traits);
    for (const flag of ["container", "consumable", "portable"]) check(t[flag] === undefined || typeof t[flag] === "boolean");
    check(!(t.consumable && (t.container || t.portable === false)));
    templates.set(key, t as Template);
  }
  const seeds = new Map<string, Item>();
  check(Array.isArray(raw.items));
  for (const value of raw.items) {
    const r = fields(value, ["id", "template", "name", "traits", "owner", "at", "quantity", "offered"]);
    identifier(r.id); identifier(r.template);
    const t = templates.get(r.template);
    check(t && !seeds.has(r.id));
    if (r.name !== undefined) label(r.name);
    traits(r.traits);
    if (r.owner !== null) label(r.owner);
    const at = fields(r.at, ["kind", "id"]);
    check(at.kind === "actor" || at.kind === "place" || at.kind === "container");
    if (at.kind === "container") identifier(at.id);
    else label(at.id);
    const quantity = r.quantity === undefined ? 1 : r.quantity;
    check(typeof quantity === "number" && Number.isSafeInteger(quantity) && quantity > 0 && (quantity === 1 || t.consumable));
    check(t.portable !== false || at.kind === "place");
    check(r.offered === undefined || typeof r.offered === "boolean");
    check(!r.offered || (at.kind === "actor" && at.id === r.owner && at.id !== "玩家" && !t.container && !t.consumable));
    seeds.set(r.id, { id: r.id, template: r.template, name: r.name ?? t.name, at: at as ItemPosition,
      traits: { ...t.traits, ...r.traits as Item["traits"] }, owner: r.owner, quantity, offered: r.offered === true,
      container: t.container ?? false, consumable: t.consumable ?? false, portable: t.portable ?? true });
  }
  for (const item of seeds.values()) {
    if (item.at.kind === "container") check(!item.container && seeds.get(item.at.id)?.container);
  }
  // Observed objects can use any configured template or just their own name.
  function discovered(id: string, name: string, key?: string): Item {
    const template = key === undefined ? undefined : templates.get(key);
    check(key === undefined || template, "item_template_unknown");
    check(template?.portable !== false, "item_fixed");
    return { id, name, template: key ?? "object", traits: { ...template?.traits }, offered: false, portable: true,
      container: template?.container ?? false, consumable: template?.consumable ?? false, owner: null,
      at: { kind: "actor", id: "玩家" }, quantity: 1 };
  }
  return { seeds, discovered };
}
