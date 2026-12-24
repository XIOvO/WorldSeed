import test from "node:test";
import assert from "node:assert/strict";
import { reviewStart, checkedReview } from "../src/adapters/scene-review.ts";
import { reviewNarrative } from "../src/web/narrative.ts";
import {
  openingArc,
  openingLife,
  fillOregairuOpeningDefaults,
  offlineOregairuClub,
} from "../src/worlds/oregairu-club.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { stepFor } from "../src/web/participation.ts";
import type { FlagChange, StoryFlagsV1 } from "../src/sdk/services/story-rules.ts";

test("long opening preserves original player material separately from reviewed profile", async () => {
  const past = "独".repeat(3999) + "处";
  const fields = [{ label: "过往经历", value: past }];
  const profile = "学生".repeat(3000);
  const plan = await reviewStart(
    {
      date: "2016-04-11",
      time: "15:30:00",
      location: "教室",
      options: openingLife,
      fields,
      opportunity: openingArc,
    },
    "model",
    async (_, data) => {
      assert.equal(JSON.parse(data).fields[0].value, past);
      return {
        location: "教室",
        profile,
        scene: "放学了。",
        relationships: [],
        participate: true,
        reason: "独处偏好",
      };
    },
    new AbortController().signal,
  );
  assert.ok("participate" in plan && plan.participate);
  assert.throws(() => checkedReview({ profile: profile + "a", scene: "a" }));
  const game = await openPlayerWorld(offlineOregairuClub());
  try {
    const answers = fillOregairuOpeningDefaults({ name: "测试", "past-experience": past });
    assert.throws(() => game.opening!.preview({ ...answers, "past-experience": past + "过" }));
    await game.opening!.confirm({ ...answers, "opening-profile": profile });
    assert.equal(game.opening!.current()?.answers["past-experience"], past);
    assert.equal(game.opening!.current()?.answers["opening-profile"], profile);
  } finally {
    await game.close();
  }
});

test("chosen route waits for the actual exchange and follows calendar and flags", async () => {
  const date = "2016-04-11";
  const pack = {
    events: [
      { id: openingArc.first, at: date + "T15:50:00", location: "a" },
      { id: openingArc.next, at: date + "T16:15:00", location: "b" },
    ],
    characters: [
      { id: openingArc.lead, name: "老师" },
      { id: openingArc.partner, name: "同学" },
    ],
    locations: [
      { id: "a", name: "办公室" },
      { id: "b", name: "部室" },
    ],
  };
  const view = {
    opening: { current: { answers: { "start-date": date, "opening-arc": "" } } },
    clock: { date, time: "15:30:00" },
    location: "教室",
    exits: ["走廊", "门厅"],
  };
  const changes: Record<string, FlagChange[]> = {};
  const flags: StoryFlagsV1 = {
    changes: (k) => changes[k] ?? [],
    definition: () => undefined,
    handles: () => false,
    cursor: () => 0,
  };
  const mark = (key: string, n: number) =>
    (changes[key] = [{ sourceEventId: n, at: date + "T15:50:00", revision: 1, value: true }]);
  const read = () => stepFor(pack, openingArc, flags, view, { 走廊: ["办公室", "部室"] });
  assert.equal(read(), undefined);
  view.opening.current.answers["opening-arc"] = openingArc.first;
  assert.equal(read()?.move, "走廊");
  view.location = "办公室";
  view.clock.time = "15:50:00";
  mark("path-started", 2);
  assert.equal(read()?.stage, "talk");
  mark("path-exchanged", 3);
  assert.equal(read()?.stage, "join");
  const r = await reviewNarrative(
    "我跟着老师出去",
    {
      clock: null,
      location: "办公室",
      actors: [],
      exits: view.exits,
      story: { step: read(), choices: [], resolved: [], moments: [], changedFlags: 2 },
      flagValues: { "path-exchanged": true },
      player: { personality: "独处" },
    },
    async (_, data) => {
      assert.equal(JSON.parse(data).flagValues["path-exchanged"], true);
      assert.equal(JSON.parse(data).player.personality, "独处");
      return { destination: "门厅" };
    },
  );
  assert.equal(r.destination, "门厅", "路线提示不能覆盖本次建议");
  mark("path-joined", 4);
  assert.equal(read()?.stage, "joined");
});
