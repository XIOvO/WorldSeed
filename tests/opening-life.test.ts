import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import {
  fillOregairuOpeningDefaults,
  offlineOregairuClub,
  openingLife,
} from "../src/worlds/oregairu-club.ts";
import { attachLife, lifePlan } from "../src/adapters/opening-life.ts";
import { reviewStart } from "../src/adapters/scene-review.ts";
import { CONTEXT_V1, type ContextV1 } from "../src/sdk/services/context.ts";
import { startWebServer } from "../src/web-server.ts";

const source = "由比滨结衣是姐姐，和姐姐住在一起。";
const answers = {
  "family-name": "由比滨",
  "given-name": "夏树",
  background: source,
  personality: "秘密不外传",
  "start-date": "2016-04-11",
};
const proposal = {
  profile: "私有摘要",
  scene: "窗外传来车声。",
  location: "由比滨家",
  home: "由比滨家",
  identity: "学生",
  routine: "搭车上学",
  item: "学生证",
  relationships: [
    {
      actor: "由比滨结衣",
      evidence: source,
      relation: "姐弟",
      shared: "从小同住",
      impression: "有点倔强",
      contact: true,
    },
  ],
};

test("GM start uses declared locations, contacts, items and exact player evidence", async () => {
  const plan = await reviewStart(
    {
      options: openingLife,
      fields: [{ label: "背景", value: source }],
      date: "2016-04-11",
      time: "15:30",
      location: "侍奉部部室",
    },
    "model",
    async (_, input) => {
      assert.match(input, /由比滨家/);
      return proposal;
    },
    AbortSignal.timeout(1000),
  );
  assert.equal("location" in plan && plan.location, proposal.location);
  const link = proposal.relationships[0];
  for (const bad of [
    { location: "未知" },
    { home: "未知" },
    { item: "不存在" },
    { relationships: [link, link] },
    { relationships: [{ ...link, actor: "雪之下雪乃" }] },
    { relationships: [{ ...link, evidence: "虚构的由比滨结衣" }] },
  ]) {
    assert.throws(() => lifePlan({ ...proposal, ...bad }, openingLife, [source]));
  }
});
test("opening rolls back all owners on invalid item, keeps actor knowledge on SQLite reload and phone context", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ws-origin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "save.sqlite");
  const data = fillOregairuOpeningDefaults(answers);
  const extras = attachLife(proposal, openingLife, data);
  let game = await openPlayerWorld(offlineOregairuClub(), path);
  try {
    await assert.rejects(game.opening!.confirm(data, undefined, { ...extras, item: "bad\u0000item" }));
    assert.equal(game.opening!.current(), null);
    await game.opening!.confirm(data, undefined, extras);
    await game.close();
    game = await openPlayerWorld(offlineOregairuClub(), path);
    assert.deepEqual(
      game.phone!.contacts().map((c) => c.actor),
      ["由比滨结衣"],
    );
    const context = game.host.service<ContextV1>(CONTEXT_V1)!;
    const prompt = (id: string, location: string) =>
      context.build(
        {
          self: { id, profile: "" },
          scene: { location, visibleCharacterIds: [id] },
          playerText: "你好",
          recentPublicDialogue: [],
        },
        [],
      ).prompt;
    for (const mode of ["侍奉部部室", "手机私信"]) {
      const family = prompt("由比滨结衣", mode);
      assert.match(family, /从小同住/);
      assert.match(family, /姐弟/);
      assert.doesNotMatch(family, /秘密不外传/);
      assert.doesNotMatch(prompt("雪之下雪乃", mode), /夏树|姐弟|从小同住|秘密不外传/);
    }
  } finally {
    await game.close();
  }
});
test("web confirms a real home start, phone, equipment, and reachable exits together", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ws-web-origin-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
  });
  try {
    const initial = (await (await fetch(server.url + "/api/state")).json()) as { save: { number: number } };
    const response = await fetch(server.url + "/api/opening/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answers, review: proposal, save: initial.save.number }),
    });
    const state = (await response.json()) as {
      location: string;
      exits: string[];
      inventory: { carried: { name: string }[] };
    };
    assert.ok(response.ok, JSON.stringify(state));
    assert.equal(state.location, proposal.home);
    assert.deepEqual((state as { homeRoute?: string[] }).homeRoute, [proposal.home]);
    const post = async (path: string, body: object) => {
      const res = await fetch(server.url + "/api/" + path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) assert.fail(await res.text());
      return (await res.json()) as {
        inventory: { nearby: { id: string }[] };
        calendar: { date: string };
        reminders: { id: number }[];
      };
    };
    const dropped = await post("inventory/action", {
      save: initial.save.number,
      id: "opening-item",
      action: "drop",
    });
    assert.ok(dropped.inventory.nearby.some((i) => i.id === "opening-item"));
    await post("inventory/action", { save: initial.save.number, id: "opening-item", action: "take" });
    const plan = await post("phone/plan", { date: "2016-04-11", time: "15:30", title: "提醒" });
    assert.equal(plan.calendar.date, "2016-04-11");
    assert.equal(plan.reminders.length, 1);
    const seen = await post("phone/dismiss", { id: plan.reminders[0].id });
    assert.equal(seen.reminders.length, 0);
    assert.ok(state.exits.includes("稻毛海岸站"));
    assert.ok(state.inventory.carried.some((i) => i.name === "学生证"));
    const phone = (await (await fetch(server.url + "/api/phone")).json()) as {
      contacts: { actor: string }[];
    };
    assert.deepEqual(
      phone.contacts.map((c) => c.actor),
      ["由比滨结衣"],
    );
    const moved = await post("move", { destination: "稻毛海岸站" });
    assert.deepEqual((moved as { homeRoute?: string[] }).homeRoute, ["稻毛海岸站", "由比滨家"]);
    await post("new-game", {});
    const prior = (await post("opening/previous", {})) as unknown as { answers: Record<string, string> };
    assert.deepEqual(prior.answers, answers);
  } finally {
    await server.close();
  }
});
