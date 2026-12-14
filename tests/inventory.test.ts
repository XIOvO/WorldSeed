import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { depart, finishJourney, speakHere } from "../src/adapters/place-travel.ts";
import { discover } from "../src/adapters/inventory.ts";
import { upgradeAdditiveSave } from "../src/adapters/save-upgrade.ts";
import type { PluginModule, WorldProfile } from "../src/sdk/index.ts";
import { INVENTORY_V1, INVENTORY_CONTEXT_V1, type InventoryV1 } from "../src/sdk/services/inventory.ts";
import { CONTEXT_V1, type ContextV1, type ContextSourceV1 } from "../src/sdk/services/context.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { inventory } from "../src/plugins/inventory/index.ts";
import type { InventoryConfig } from "../src/plugins/inventory/config.ts";
import { inventoryContext } from "../src/plugins/inventory-context/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { placeCampus } from "../src/worlds/place-campus.ts";
import { inventoryCampus, inventoryUpgrade, campusInventory, withInventory } from "../src/worlds/inventory-campus.ts";

type Host = Awaited<ReturnType<typeof boot>>;
const view = (h: Host) => h.service<InventoryV1>(INVENTORY_V1)!.view();
const act = (h: Host, action: string, id: string, target?: string) => h.execute({ id: randomUUID(), type: "items.act",
  payload: { action, id, ...(target ? { target } : {}) } });
async function go(h: Host, destination: string) { await depart(h, destination); await finishJourney(h); }
function scratch() { return mkdtempSync(join(tmpdir(), "ws-inventory-")); }
function state(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return JSON.parse(String(db.prepare("SELECT value FROM state WHERE namespace='items'").get()!.value)); }
  finally { db.close(); }
}

test("reading templates is lazy, borrowing changes custody, and a bag follows its actual location across restart", async () => {
  const dir = scratch(), file = join(dir, "test.sqlite");
  try {
    const first = await boot(inventoryCampus, file);
    try {
      const preview = view(first);
      assert.equal(preview.offers[0].traits.装帧, "平装");
      assert.equal(preview.offers[0].traits.书名, "雨后的车站");
      preview.carried[0].at.id = "同桌";
      assert.equal(view(first).carried[0].at.id, "玩家");
      assert.deepEqual(first.history(), []);
      assert.deepEqual(state(file), { revision: 0, changes: {} });
      act(first, "borrow", "novel");
      act(first, "pack", "novel", "bag");
      const book = view(first).carried.find(i => i.id === "novel")!;
      assert.deepEqual([book.owner, book.holder, book.at.id], ["同桌", "玩家", "bag"]);
      assert.throws(() => act(first, "gift", "novel", "同桌"), /item_handoff_invalid/);
      await go(first, "图书馆");
      assert.throws(() => act(first, "return", "novel"), /item_owner_absent/);
      act(first, "drop", "bag");
      assert.equal(view(first).nearby.find(i => i.id === "novel")!.holder, null);
      await go(first, "走廊");
      assert.equal(view(first).carried.length, 0);
      assert.throws(() => act(first, "take", "novel"), /item_unavailable/);
      assert.throws(() => act(first, "borrow", "novel"), /item_not_offered/);
    } finally { await first.close(); }
    assert.deepEqual(Object.keys(state(file).changes).sort(), ["bag", "novel"]);
    const h = await boot(inventoryCampus, file);
    try {
      await go(h, "图书馆");
      assert.equal(view(h).nearby.find(i => i.id === "guide")!.traits.装帧, "精装");
      act(h, "take", "bag");
      assert.equal(view(h).carried.find(i => i.id === "novel")!.holder, "玩家");
      await go(h, "走廊");
      act(h, "return", "novel");
      assert.equal(view(h).offers[0].owner, "同桌");
      assert.equal(view(h).carried.length, 1);
    } finally { await h.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("consumption is idempotent by command id and a depleted stack cannot respawn", async () => {
  const dir = scratch(), file = join(dir, "coffee.sqlite");
  try {
    const h = await boot(inventoryCampus, file);
    try {
      act(h, "take", "coffee");
      act(h, "pack", "coffee", "bag");
      const command = { id: "sip", type: "items.act", payload: { action: "consume", id: "coffee" } };
      const receipt = h.execute(command);
      assert.deepEqual(h.execute(command), receipt);
      assert.equal(view(h).carried.find(i => i.id === "coffee")!.quantity, 1);
      act(h, "consume", "coffee");
      const snapshot = h.history();
      assert.throws(() => act(h, "consume", "coffee"), /item_unavailable/);
      assert.throws(() => act(h, "take", "coffee"), /item_unavailable/);
      await assert.rejects(discover(h, "coffee", "新咖啡"), /item_already_known/);
      assert.deepEqual(h.history(), snapshot);
    } finally { await h.close(); }
    const loaded = await boot(inventoryCampus, file);
    try {
      assert.deepEqual(view(loaded).nearby, []);
      assert.equal(view(loaded).carried.length, 1);
      assert.equal(state(file).changes.coffee.quantity, 0);
    } finally { await loaded.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("handoff and permanent gift differ, forged owners, remote transfers and travel interactions fail", async () => {
  const h = await boot(inventoryCampus);
  try {
    await discover(h, "note", "便签");
    assert.throws(() => act(h, "give", "note", "管理员"), /item_handoff_invalid/);
    assert.throws(() => h.execute({ id: "forge", type: "items.act", payload: { action: "take", id: "novel", owner: "玩家" } }), /inventory_invalid/);
    assert.throws(() => act(h, "take", "novel"), /item_unavailable/);
    act(h, "give", "note", "同桌");
    assert.equal(view(h).lent[0].owner, "玩家");
    act(h, "return", "note");
    act(h, "gift", "note", "同桌");
    assert.equal(view(h).lent.length, 0);
    assert.throws(() => act(h, "return", "note"), /item_owner_absent/);
    assert.ok(h.service<InventoryV1>(INVENTORY_V1)!.cues("同桌", "走廊").items.some(i => i.name === "便签"));
    await depart(h, "图书馆");
    assert.throws(() => act(h, "take", "guide"), /inventory_in_transit/);
    assert.throws(() => view(h), /inventory_in_transit/);
    await finishJourney(h);
    act(h, "take", "guide");
  } finally { await h.close(); }
});

test("fixed storage, moving objects between containers, and invalid nesting", async () => {
  const h = await boot(inventoryCampus);
  try {
    h.execute({ id: "wait", type: "clock.advance", payload: { seconds: 23340 } });
    await go(h, "侍奉部活动室");
    assert.throws(() => act(h, "take", "cabinet"), /item_fixed/);
    assert.throws(() => act(h, "pack", "bag", "cabinet"), /item_pack_invalid/);
    act(h, "take", "cup");
    act(h, "pack", "cup", "bag");
    act(h, "pack", "cup", "cabinet");
    assert.equal(view(h).nearby.find(i => i.id === "cup")!.at.id, "cabinet");
    await go(h, "走廊");
    assert.throws(() => act(h, "take", "cup"), /item_unavailable/);
    act(h, "take", "coffee");
    assert.throws(() => act(h, "pack", "coffee", "cabinet"), /container_unavailable/);
  } finally { await h.close(); }
});

test("new template-backed items keep their properties inside a loaned bag and after restart", async () => {
  const dir = scratch(), file = join(dir, "new.sqlite");
  try {
    const h = await boot(inventoryCampus, file);
    try {
      await assert.rejects(discover(h, "milk", "牛奶", { template: "unknown" }), /item_template_unknown/);
      await discover(h, "milk", "牛奶", { template: "drink" });
      act(h, "pack", "milk", "bag");
      assert.throws(() => act(h, "gift", "bag", "同桌"), /item_handoff_invalid/);
      act(h, "give", "bag", "同桌");
      assert.equal(view(h).carried.length, 0);
      assert.throws(() => act(h, "consume", "milk"), /item_not_consumable/);
    } finally { await h.close(); }
    const loaded = await boot(inventoryCampus, file);
    try {
      act(loaded, "return", "bag");
      const milk = view(loaded).carried.find(i => i.id === "milk")!;
      assert.deepEqual([milk.name, milk.traits.毫升, milk.holder, milk.at.id], ["牛奶", 250, "玩家", "bag"]);
      act(loaded, "consume", "milk");
      assert.equal(view(loaded).carried.length, 1);
    } finally { await loaded.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("malformed templates, duplicate ids, dangling and recursive containers fail at mount", async () => {
  const bad: ((c: InventoryConfig) => void)[] = [
    c => c.items.push(c.items[0]), c => c.items[0].template = "missing", c => c.items[1].quantity = -2,
    c => c.templates.bag.consumable = true, c => c.items[0].at = { kind: "container", id: "bag" },
    c => c.items[1].at = { kind: "container", id: "missing" }, c => c.items[5].at.id = "coffee",
    c => Object.assign(c.items[0], { unkown: true }), c => c.items[2].quantity = 0,
  ];
  for (const change of bad) {
    const config = structuredClone(campusInventory); change(config);
    await assert.rejects(boot(withInventory(placeCampus, config)), /inventory_invalid/);
  }
});

test("offline model can propose an observation or new item, without gaining state-write access", async () => {
  const faux = fauxProvider({ provider: "inventory-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const prompts: string[] = [];
  faux.setResponses([
    { capability: "item.observe.v1", args: { reason: "只是看了一眼" } },
    { capability: "item.pickup.v1", args: { name: "蓝色纸鹤" } },
    ...[1, 2, 3].map(() => ({ capability: "dialogue.speak.v1", args: { text: "嗯。" } })),
  ].map(answer => request => {
    prompts.push(String(request.messages[0].content));
    return fauxAssistantMessage(JSON.stringify(answer));
  }));
  const h = await boot({ ...inventoryCampus, plugins: inventoryCampus.plugins.map(p => p.module.id !== "decision-v1-adapter" ? p :
    { module: piDecision({ provider: faux.provider, mode: "offline" }, true), config: { provider: faux.provider.id, model: "fixture", mode: "offline" } }) });
  try {
    const model = h.service<DecisionV1>(DECISION_V1)!;
    assert.equal(await discover(h, "crane", "我看着窗台上的纸鹤", { decision: model }), null);
    assert.deepEqual(h.history(), []);
    await discover(h, "crane", "我拿走窗台上的蓝色纸鹤", { decision: model });
    act(h, "pack", "crane", "bag");
    act(h, "drop", "bag");
    await speakHere(h, "同桌", "早上好");
    await speakHere(h, "同桌", "这里有什么东西？");
    act(h, "take", "bag");
    act(h, "gift", "crane", "同桌");
    await speakHere(h, "同桌", "你现在带了什么？");
    assert.ok(!prompts[2].includes(INVENTORY_CONTEXT_V1));
    const lines = (i: number) => prompts[i].split("\n").filter(line => line.includes(INVENTORY_CONTEXT_V1));
    assert.equal(lines(3).length, 1);
    const fragment = JSON.parse(lines(3)[0]);
    assert.equal(fragment.stability, "dynamic");
    assert.match(fragment.text, /自己持有小说/);
    assert.match(fragment.text, /此处可见书包/);
    assert.doesNotMatch(prompts[3], /纸鹤|茶杯|社团手册|雨后的车站/);
    assert.match(lines(4)[0], /自己持有蓝色纸鹤/);
    assert.ok(JSON.parse(lines(4)[0]).text.length <= 160);
    const source = h.service<ContextSourceV1>(INVENTORY_CONTEXT_V1)!;
    assert.deepEqual(source.read({ scope: "public" }), []);
    assert.deepEqual(source.read({ scope: "actor", actorId: "管理员", location: "走廊", visibleCharacterIds: ["管理员"], playerText: "有什么" }), []);
  } finally { await h.close(); }
});

test("late or forged discovery proposals cannot move the item into a different scene or change its owner", async () => {
  const h = await boot(inventoryCampus);
  try {
    const late: DecisionV1 = { async decide() {
      await go(h, "图书馆");
      return { capability: "item.pickup.v1", args: { name: "纸鹤" } };
    } };
    await assert.rejects(discover(h, "paper", "捡起纸鹤", { decision: late }), /prepared_stale/);
    const forged: DecisionV1 = { async decide() { return { capability: "item.pickup.v1", args: { name: "纸鹤", owner: "管理员" } }; } };
    await assert.rejects(discover(h, "paper", "捡起纸鹤", { decision: forged }), /action_args_invalid/);
    assert.ok(h.history().every(e => e.type !== "items.changed"));
    await discover(h, "paper", "纸鹤");
    await assert.rejects(discover(h, "paper", "纸鹤"), /item_already_known/);
    assert.equal(view(h).carried.filter(i => i.id === "paper").length, 1);
  } finally { await h.close(); }
});

test("closed place save gets an independent additive branch, retaining time, navigation and old file", async () => {
  const dir = scratch(), src = join(dir, "place.sqlite"), dest = join(dir, "inventory.sqlite");
  try {
    const base = await boot(placeCampus, src);
    try { assert.equal(base.service(INVENTORY_V1), undefined); await go(base, "图书馆"); } finally { await base.close(); }
    const original = readFileSync(src);
    const result = await upgradeAdditiveSave(src, dest, placeCampus, inventoryUpgrade);
    assert.deepEqual(result.addedNamespaces, ["items"]);
    assert.deepEqual(readFileSync(src), original);
    const upgraded = await boot(inventoryUpgrade, dest);
    try {
      assert.equal(view(upgraded).location, "图书馆");
      act(upgraded, "take", "guide");
      assert.ok(upgraded.history().some(e => e.type === "move.arrived"));
    } finally { await upgraded.close(); }
    await assert.rejects(boot(inventoryCampus, dest), /composition_incompatible/);
    const old = await boot(placeCampus, src);
    try { assert.equal(old.history().some(e => e.type === "items.changed"), false); } finally { await old.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("managed CLI reloads and branches without duplicating consumed items or newly tracked objects", () => {
  const dir = scratch();
  function play(input: string) {
    const r = spawnSync(process.execPath, [resolve("src/cli.ts"), "inventory-campus", "--saves"], {
      cwd: dir, input: input + "\nquit\n", encoding: "utf8", timeout: 20000,
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  }
  try {
    const text = play("take coffee\nconsume coffee\nfind note 便签\npack note bag\nsave 午后\nconsume coffee\ndrop bag\nload 2\nitems");
    assert.match(text, /剩余 1[\s\S]*剩余 0[\s\S]*罐装咖啡 ×1/);
    assert.match(text, /随身  note · 便签 ×1 \/ 放在 bag/);
    assert.match(play("items\nfind note 便签"), /随身  note · 便签[\s\S]*编号已使用/);
    assert.match(play("resume 1\nitems"), /此处  note · 便签/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("cold provider replacement, version upgrades, missing dependencies and source substitution", async () => {
  const replace = (old: PluginModule, module: PluginModule): WorldProfile => ({ ...inventoryCampus,
    plugins: inventoryCampus.plugins.map(p => p.module === old ? { ...p, module } : p) });
  for (const provider of [inventory, inventoryContext]) {
    await assert.rejects(boot({ ...inventoryCampus, plugins: inventoryCampus.plugins.filter(p => p.module !== provider) }), /plugin_dependency_missing/);
    await assert.rejects(boot(replace(provider, { ...provider, apply() {} })), /declared_service_missing/);
    const h = await boot(replace(provider, { ...provider, version: "1.0.1" }));
    try { act(h, "take", "coffee"); assert.equal(view(h).carried.length, 2); } finally { await h.close(); }
  }
  const alternate: PluginModule = { id: "other", version: "1.0.0", inject: [], provides: [INVENTORY_V1],
    apply(ctx) {
      ctx.provide(INVENTORY_V1, {
        view: () => ({ location: "走廊", carried: [], nearby: [], offers: [], lent: [] }),
        cues: () => ({ revision: 0, items: [{ name: "纸飞机", quantity: 1, scope: "scene" }] }),
      } satisfies InventoryV1);
    } };
  const source: PluginModule = { id: "other-context", version: "1.0.0", inject: [], provides: [INVENTORY_CONTEXT_V1],
    apply(ctx) {
      ctx.provide(INVENTORY_CONTEXT_V1, { read: q => q.scope === "actor" ? [{ id: "other", revision: "1",
        audience: { kind: "actor", actorId: q.actorId }, stability: "dynamic", priority: 10, required: false, text: "纸飞机" }] : [] } satisfies ContextSourceV1);
    } };
  for (const profile of [replace(inventory, alternate), replace(inventoryContext, source)]) {
    const h = await boot(profile);
    try {
      const result = h.service<ContextV1>(CONTEXT_V1)!.build({ self: { id: "同桌", profile: "" },
        scene: { location: "走廊", visibleCharacterIds: ["同桌"] }, playerText: "这里有什么？", recentPublicDialogue: [] }, []);
      assert.match(result.prompt, /纸飞机/);
      assert.doesNotMatch(result.stablePrefix, /纸飞机/);
    } finally { await h.close(); }
  }
});
