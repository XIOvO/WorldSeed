import assert from "node:assert/strict";
import test from "node:test";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { buildPlayerProjection } from "../src/adapters/web-projection.ts";
import { loadAssetPack } from "../src/adapters/asset-pack.ts";
import { BOND_V1, type BondV1 } from "../src/sdk/services/bond.ts";
import { DAILY_MEMORY_V3, type EventDailyMemory } from "../src/sdk/services/event-consumers.ts";
import { fillOregairuOpeningDefaults, offlineOregairuClub } from "../src/worlds/oregairu-club.ts";

test("oregairu-club wires bond evolution and daily memory into web projection", async () => {
  const game = await openPlayerWorld(offlineOregairuClub(), ":memory:");
  try {
    await game.opening!.confirm(fillOregairuOpeningDefaults({
      "start-date": "2016-05-16",
      "family-name": "藤原",
      "given-name": "悠",
      relation: "member",
      appearance: "黑发",
      personality: "温和",
      background: "二年级",
      "past-experience": "刚加入侍奉部",
    }));

    const bond = game.host.service<BondV1>(BOND_V1);
    const memory = game.host.service<EventDailyMemory>(DAILY_MEMORY_V3);
    assert.ok(bond, "BOND_V1 should be mounted");
    assert.ok(memory, "DAILY_MEMORY_V3 should be mounted");

    const beforeYukino = bond.get("雪之下雪乃")!;
    assert.equal(beforeYukino.stage, "acquaintance");
    assert.equal(beforeYukino.addressAs, "藤原同学");

    await game.speak("谢谢你泡的红茶，很好喝", ["雪之下雪乃"]);
    const afterSpeak = bond.get("雪之下雪乃")!;
    assert.ok(afterSpeak.score > beforeYukino.score, "warm dialogue should increase bond score");
    assert.equal(afterSpeak.interactions, 1);

    const proj = buildPlayerProjection("oregairu-club", game, loadAssetPack(null), null);
    assert.ok(proj.bonds && proj.bonds.length > 0, "projection should include bonds");
    assert.equal(proj.bonds.find(b => b.actor === "雪之下雪乃")?.score, afterSpeak.score);

    // Advance past midnight so daily memory consolidates day 1.
    await game.explicit({ id: "time.wait", args: { seconds: String(9 * 3600) } });
    const days = memory.read("雪之下雪乃");
    assert.ok(days.length >= 1, "day 1 should consolidate into DAILY_MEMORY_V3");
  } finally {
    await game.close();
  }
});
