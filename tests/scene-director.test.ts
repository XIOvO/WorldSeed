import test from "node:test";
import assert from "node:assert/strict";
import { continueScene } from "../src/web/director.ts";
import { advanceScene } from "../src/web/story.ts";
import type { PlayerGame, WebRuntime } from "../src/web/runtime.ts";

test("an old movement token or a conversation never counts as consent to travel", async () => {
  const state = { clock: {}, story: { step: { cursor: "current", stage: "talk" } } };
  const rt = { projectState: () => state } as unknown as WebRuntime;
  for (const cursor of ["", "old", "current"]) {
    const result = await continueScene(
      rt,
      {} as PlayerGame,
      cursor,
      async () => {
        throw Error("unexpected travel");
      },
      new AbortController().signal,
    );
    assert.equal(result, state);
  }
});

test("ordinary reply returns control, voluntary silence gives GM one optional reaction", async () => {
  const reactions: Record<string, string>[] = [];
  const plans = [{}, { actor: "乙", text: "还在吗？" }, { actor: "甲", text: "我在。" }];
  const state = {
    actors: ["甲", "乙"],
    location: "会场",
    clock: { date: "2026-01-01", time: "12:00:00" },
    opening: { current: null },
    transcript: [],
  };
  const rt = {
    projectState: () => state,
    world: {},
    profile: { id: "test" },
    sceneReferences: { enabled: false },
    loadedWsp: {
      events: [{ id: "e", participants: ["a", "b"], text: "会面" }],
      characters: [
        { id: "a", name: "甲" },
        { id: "b", name: "乙" },
      ],
    },
    modelAccess: { planScene: async () => plans.shift() },
    recordMaintenance: () => {},
  } as unknown as WebRuntime;
  const game = {
    host: {
      latestSequence: () => 1,
      historySince: () => [],
      service: () => ({ context: () => [{ id: "meeting:e", intro: { actor: "甲", text: "你好" } }] }),
    },
    storyEvent: async (type: string, p: Record<string, string>) => {
      assert.equal(type, "wsp.react");
      reactions.push(p);
      return { maintenance: {} };
    },
  } as unknown as PlayerGame;
  await advanceScene(rt, game);
  assert.equal(plans.length, 3);
  for (const count of [0, 1, 2]) {
    await advanceScene(rt, game, undefined, undefined, "玩家保持沉默");
    assert.equal(reactions.length, count);
  }
  assert.deepEqual(
    reactions.map((r) => r.actor),
    ["乙", "甲"],
  );
  assert.ok(reactions.every((r) => !r.closing));
});
