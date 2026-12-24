import test from "node:test";
import assert from "node:assert/strict";
import { sceneFrame, directTarget, targetFor } from "../src/web/scene-state.ts";
import { createModelAccess } from "../src/adapters/model-access.ts";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";

test("scene respects arrival, witnesses, speaker attribution and explicit address", () => {
  const state = { location: "房间", actors: ["甲", "乙"], clock: null };
  const line = {
    type: "talk.spoke",
    payload: {
      character: "甲",
      player: "刚才说什么？",
      reply: "问你呢？",
      location: "房间",
      audience: ["甲"],
    },
  };
  const events = [line, { type: "move.arrived", payload: {} }, line];
  const frame = sceneFrame(state, events);
  assert.equal(targetFor("乙", "甲", state.actors), "乙");
  assert.equal(targetFor("丙", "甲", state.actors), undefined);
  assert.equal(targetFor("甲", "甲", state.actors), undefined);
  assert.equal(frame.recent.length, 2);
  assert.equal(frame.recent[0].to, "甲");
  assert.equal(frame.pending?.askedBy, "甲");
  assert.equal(directTarget("当然记得。", frame), "甲");
  assert.equal(directTarget("乙，你呢？", frame), "乙");
  assert.equal(directTarget("你们呢？", frame), undefined);
  assert.equal(directTarget("这是乙的东西吗？", frame), undefined);
  assert.equal(sceneFrame(state, events, "乙").recent.length, 0);
  assert.equal(sceneFrame(state, [line, { type: "move.arrived", payload: {} }]).focus, undefined);
});

test("GM task overrides and legacy opening fallback are independent", async () => {
  const faux = fauxProvider({ provider: "gm-test", models: [{ id: "test" }], tokensPerSecond: 100000 });
  const model = { provider: "local", model: "test" };
  const calls: string[] = [];
  const access = createModelAccess({
    providers: { local: { provider: faux.provider, mode: "offline" } },
    models: { base: model, opening: model, quick: model },
    defaultModel: "base",
    tasks: { opening: "opening", routing: "quick" },
    allow: (r) => {
      calls.push(r.task + "/" + r.preset);
      return true;
    },
  });
  faux.setResponses([1, 2].map(() => fauxAssistantMessage("{}")));
  await access.planScene("场景", "{}", AbortSignal.timeout(3000));
  await access.routeScene("选人", "{}", AbortSignal.timeout(3000));
  assert.ok(calls.includes("gm/opening"));
  assert.ok(calls.includes("routing/quick"));
});
