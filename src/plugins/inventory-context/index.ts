import type { PluginModule } from "../../sdk/index.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import { INVENTORY_V1, INVENTORY_CONTEXT_V1, type InventoryV1 } from "../../sdk/services/inventory.ts";

export const inventoryContext: PluginModule = {
  id: "inventory-context", version: "1.0.0", inject: [INVENTORY_V1], provides: [INVENTORY_CONTEXT_V1],
  apply(ctx) {
    const inventory = ctx.get(INVENTORY_V1) as InventoryV1;
    const source: ContextSourceV1 = {
      read(query) {
        if (query.scope !== "actor" || !query.visibleCharacterIds.includes(query.actorId)) return [];
        const { items, revision } = inventory.cues(query.actorId, query.location);
        const broad = /物品|东西|有什么|带了什么|拿着什么/.test(query.playerText);
        const relevant = items.filter(item => query.playerText.includes(item.name));
        if (broad) relevant.push(...items.filter(item => !query.playerText.includes(item.name)));
        let text = "";
        for (const item of relevant.slice(0, 3)) {
          const next = (text ? "，" : "") + (item.scope === "self" ? "自己持有" : "此处可见") +
            item.name + (item.quantity === 1 ? "" : "×" + item.quantity);
          if (text.length + next.length <= 160) text += next;
        }
        if (!text) return [];
        return [{ id: "items", revision: String(revision), audience: { kind: "actor", actorId: query.actorId },
          stability: "dynamic", priority: 38, required: false, text }];
      },
    };
    ctx.provide(INVENTORY_CONTEXT_V1, source);
  },
};
