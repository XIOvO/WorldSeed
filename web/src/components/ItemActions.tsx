import type { InventoryView, InventoryItemView } from "../types.ts";

export type ItemHandler = (action: string, id: string, target?: string) => void;
export function ItemActions({
  item,
  inventory,
  actors,
  busy,
  run,
}: {
  item: InventoryItemView;
  inventory: InventoryView;
  actors: string[];
  busy: boolean;
  run: ItemHandler;
}) {
  if (!item.portable) return null;
  const actions: { label: string; verb: string; target?: string }[] = [];
  if (inventory.nearby.includes(item)) actions.push({ verb: "take", label: "拿取" });
  if (inventory.offers.includes(item)) actions.push({ verb: "borrow", label: "借入" });
  if (inventory.lent.includes(item)) actions.push({ verb: "return", label: "收回" });
  if (inventory.carried.includes(item)) {
    actions.push({ verb: "drop", label: "放下" });
    if (item.at.kind === "container") actions.push({ verb: "take", label: "取出" });
    if (!item.container)
      for (const box of [...inventory.carried, ...inventory.nearby]) {
        if (box.container && box.id !== item.at.id)
          actions.push({ verb: "pack", label: "装入" + box.name, target: box.id });
      }
    if (item.owner === "玩家") {
      if (item.consumable) actions.push({ verb: "consume", label: "消耗一份" });
      for (const actor of actors) {
        actions.push({ verb: "give", label: "暂交" + actor, target: actor });
        if (
          !item.container ||
          !inventory.carried.some((other) => other.at.kind === "container" && other.at.id === item.id)
        )
          actions.push({ verb: "gift", label: "赠送给" + actor, target: actor });
      }
    } else if (item.owner && actors.includes(item.owner)) actions.push({ verb: "return", label: "归还" });
  }
  if (!actions.length) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
      {actions.map(({ verb, target, label }) => (
        <button
          type="button"
          className="vn-phone-mini-btn"
          disabled={busy}
          key={verb + "-" + target}
          onClick={() => {
            if (
              (verb === "gift" || verb === "consume") &&
              !window.confirm("确定对「" + item.name + "」执行「" + label + "」吗？")
            )
              return;
            run(verb, item.id, target);
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
