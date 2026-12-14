export const INVENTORY_V1 = "world.inventory.v1";
export const INVENTORY_CONTEXT_V1 = "world.context-source.inventory.v1";

export type ItemPosition = { kind: "place" | "actor" | "container"; id: string };
export type ItemView = {
  id: string;
  name: string;
  template: string;
  traits: Record<string, string | number | boolean>;
  owner: string | null;
  at: ItemPosition;
  holder: string | null;
  quantity: number;
  container: boolean;
  consumable: boolean;
  portable: boolean;
};
export type InventoryView = {
  location: string;
  carried: ItemView[];
  nearby: ItemView[];
  offers: ItemView[];
  lent: ItemView[];
};
export type ItemCue = { name: string; quantity: number; scope: "self" | "scene" };
export interface InventoryV1 {
  /** Trusted player interface. Contents follow the container, including after it is dropped. */
  view(): InventoryView;
  /** No ownership, internal identifiers, other actors' possessions or closed-container contents. */
  cues(actor: string, location: string): { revision: number; items: ItemCue[] };
}
