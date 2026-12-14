import { randomUUID } from "node:crypto";
import type { Command, Receipt } from "../sdk/index.ts";
import { INVENTORY_V1, type InventoryV1, type ItemView } from "../sdk/services/inventory.ts";
import { validateChoice, type ActionDescriptor, type DecisionV1, type TurnCommitPort } from "../sdk/services/turn.ts";

interface Host extends TurnCommitPort {
  execute(command: Command): Receipt;
  service<T>(name: string): T | undefined;
}

const options: ActionDescriptor[] = [
  { id: "item.observe.v1", description: "仅观察或临时使用，无需记录新物品。已有物品也选此项。",
    fields: [{ name: "reason", description: "简短说明", maxLength: 100 }] },
  { id: "item.pickup.v1", description: "当前场景中出现了此前未追踪的物品，且玩家确实将其带走。",
    fields: [{ name: "name", description: "物品名称", maxLength: 48 }] },
];

/** The caller supplies a stable source reference, not a new key on every model retry. */
export async function discover(host: Host, id: string, input: string,
  { decision, signal, template }: { decision?: DecisionV1; signal?: AbortSignal; template?: string } = {}) {
  const view = host.service<InventoryV1>(INVENTORY_V1)!.view();
  const pending = host.prepare({ id: randomUUID(), type: "items.discover", payload: { id, location: view.location, ...(template !== undefined ? { template } : {}) } }, signal);
  if (pending.kind === "committed") return pending.receipt;
  try {
    let name = input;
    if (decision) {
      const known = [...view.nearby, ...view.carried].filter(i => input.includes(i.name)).slice(0, 5);
      const choice = validateChoice(await decision.decide({
        self: { id: "玩家", profile: "已知相关物品 " + JSON.stringify(known.map(i => i.name)) },
        scene: { location: view.location, visibleCharacterIds: ["玩家"] }, playerText: input, recentPublicDialogue: [],
      }, options, signal), options);
      if (choice.capability === "item.observe.v1") return null;
      name = choice.args.name;
    }
    return host.executePrepared(pending.ticket, { name });
  } finally { host.cancelPrepared(pending.ticket); }
}

export const itemHelp = "items 查看物品 · take 拿取/取出 · drop 放下 · pack 物品 容器 · borrow 借入 · give 物品 角色 暂交 · gift 物品 角色 赠送 · return 归还/收回 · consume 消耗一份 · find 新编号 [@模板] 名称 拾取新物品";
const actions = ["take", "drop", "pack", "borrow", "give", "gift", "return", "consume"];
function describe(item: ItemView) {
  const place = item.at.kind === "container" ? "放在 " + item.at.id : item.at.id;
  const traits = Object.entries(item.traits).map(([key, value]) => key + " " + value);
  return [item.id + " · " + item.name + " ×" + item.quantity, place, "归属 " + (item.owner ?? "未指定"), ...traits].join(" / ");
}

export async function inventoryCommand(host: Host, verb: string, id: string | undefined, args: string[]) {
  if (!actions.includes(verb) && verb !== "find" && verb !== "items") return undefined;
  const inventory = host.service<InventoryV1>(INVENTORY_V1);
  if (!inventory) return undefined;
  if (verb === "items") {
    const { carried, nearby, offers, lent } = inventory.view();
    const groups: [string, ItemView[]][] = [["随身", carried], ["此处", nearby], ["可借", offers], ["借出", lent]];
    return [itemHelp, ...groups.flatMap(([label, list]) => list.map(item => label + "  " + describe(item)))].join("\n");
  }
  if (!id) throw Error(itemHelp);
  try {
    if (verb === "find") {
      const typed = args[0]?.startsWith("@");
      const name = args.slice(typed ? 1 : 0).join(" ");
      if (!name) throw Error(itemHelp);
      await discover(host, id, name, { template: typed ? args[0].slice(1) : undefined });
    } else {
      const targeted = ["pack", "give", "gift"].includes(verb);
      if (args.length !== (targeted ? 1 : 0)) throw Error(itemHelp);
      host.execute({ id: randomUUID(), type: "items.act", payload: { action: verb, id, ...(targeted ? { target: args[0] } : {}) } });
    }
    const item = inventory.view().carried.find(i => i.id === id);
    return "已完成 " + [verb, id, ...args].join(" ") + (verb === "consume" ? "，剩余 " + (item?.quantity ?? 0) : "");
  } catch (error) {
    const messages: Record<string, string> = {
      item_unavailable: "物品不在此处或已用完。", item_fixed: "固定容器不能搬走。",
      item_not_carried: "没有随身携带这件物品。", item_pack_invalid: "请将随身的普通物品放入容器。",
      container_unavailable: "容器不在此处。", item_already_packed: "物品已在该容器内。",
      item_not_offered: "现在没有人出借这件物品。", item_owner_absent: "请在双方同场时归还或收回物品。",
      item_handoff_invalid: "请确认对方在场、物品属于自己且随身携带，赠送容器前请先清空。",
      item_not_consumable: "只能消耗自己随身携带的消耗品。", item_already_known: "编号已使用，请用 items 确认原物品。",
      item_template_unknown: "没有该模板，省略 @模板 可直接记录普通物品。",
      inventory_invalid: "请检查物品编号或名称。",
    };
    if (error instanceof Error && Object.hasOwn(messages, error.message)) return messages[error.message];
    throw error;
  }
}
