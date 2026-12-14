import { object, type WorldProfile } from "../sdk/index.ts";
import { INVENTORY_CONTEXT_V1 } from "../sdk/services/inventory.ts";
import type { ContextSourceBinding } from "../sdk/services/context.ts";
import { inventory } from "../plugins/inventory/index.ts";
import type { InventoryConfig } from "../plugins/inventory/config.ts";
import { inventoryContext } from "../plugins/inventory-context/index.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import { placeCampus } from "./place-campus.ts";

export const campusInventory: InventoryConfig = {
  templates: {
    bag: { name: "书包", container: true },
    shelf: { name: "储物柜", container: true, portable: false },
    book: { name: "小说", traits: { 类型: "纸质书", 装帧: "平装" } },
    drink: { name: "罐装饮料", consumable: true, traits: { 毫升: 250 } },
    cup: { name: "茶杯", traits: { 材质: "陶瓷" } },
  },
  items: [
    { id: "bag", template: "bag", owner: "玩家", at: { kind: "actor", id: "玩家" } },
    { id: "novel", template: "book", traits: { 书名: "雨后的车站" }, owner: "同桌", at: { kind: "actor", id: "同桌" }, offered: true },
    { id: "coffee", template: "drink", name: "罐装咖啡", traits: { 口味: "微甜" }, quantity: 2, owner: null, at: { kind: "place", id: "走廊" } },
    { id: "guide", template: "book", name: "社团手册", traits: { 装帧: "精装" }, owner: null, at: { kind: "place", id: "图书馆" } },
    { id: "cabinet", template: "shelf", owner: null, at: { kind: "place", id: "侍奉部活动室" } },
    { id: "cup", template: "cup", owner: null, at: { kind: "container", id: "cabinet" } },
  ],
};

// A strict append-only option for closed place-campus saves. Keep the original context bindings.
export const inventoryUpgrade: WorldProfile = { id: "inventory-upgrade", plugins: [
  ...placeCampus.plugins, { module: inventory, config: campusInventory },
] };

// New compositions can bind the optional actor context before the context builder mounts.
export function withInventory(base: WorldProfile, config: InventoryConfig): WorldProfile {
  const plugins: WorldProfile["plugins"][number][] = [];
  for (const p of base.plugins) {
    if (p.module.id !== "context-builder") { plugins.push(p); continue; }
    const settings = object(p.config);
    const sources = [...settings.sources as unknown as ContextSourceBinding[], { service: INVENTORY_CONTEXT_V1, scope: "actor" as const }];
    plugins.push({ module: inventory, config }, { module: inventoryContext, config: null },
      { module: contextBuilder(sources), config: { ...settings, sources: sources.map(s => ({ ...s })) } });
  }
  if (!base.plugins.some(p => p.module.id === "context-builder")) plugins.push({ module: inventory, config });
  return { id: "inventory-" + base.id, plugins };
}

export const inventoryCampus: WorldProfile = { ...withInventory(placeCampus, campusInventory), id: "inventory-campus" };
