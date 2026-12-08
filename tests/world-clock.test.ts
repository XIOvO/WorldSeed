import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "../src/host/boot.ts";
import { timedWorld, timedJapaneseWorld } from "../src/worlds/timed-campus.ts";
import { WORLD_CLOCK_V1, SPEECH_DURATION_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";
import { DAY_CLOCK_V1, type DayClockV1 } from "../src/sdk/services/day-clock.ts";
import type { PluginModule, WorldProfile } from "../src/sdk/index.ts";

const base: WorldProfile = { id: "clock-fixture", plugins: [] };
const advance = (id: string, seconds: number) => ({ id, type: "clock.advance", payload: { seconds } });
const speak = (id: string, count: number) => ({ id, type: "clock.speech-time", payload: { utterances: ["你好".repeat(count / 2)] } });
const activity = { id: "walk", type: "clock.start-activity", payload: { id: "walk-library", label: "步行去图书馆", seconds: 300 } };
test("Japanese profile uses configurable 300 characters/minute; original rate stays unchanged", async () => {
  const ja = await boot(timedJapaneseWorld(base)), original = await boot(timedWorld(base));
  try {
    const command = { id: "ja-speech", type: "clock.speech-time", payload: { utterances: ["こんにちは。".repeat(60)] } };
    ja.execute(command); original.execute(command);
    assert.equal(ja.service<WorldClockV1>(WORLD_CLOCK_V1)!.view().time, "08:01:00");
    assert.equal(original.service<WorldClockV1>(WORLD_CLOCK_V1)!.view().time, "08:01:30");
  } finally { await ja.close(); await original.close(); }
});
test("world clock: dialogue consumes activity remaining time, interruption is exactly at boundary, restart and replay", async () => {
  const profile = timedWorld(base, "2025-04-08", 12 * 3600 + 30 * 60);
  const dir = mkdtempSync(join(tmpdir(), "world-clock-")), path = join(dir, "save.sqlite");
  try {
    const h = await boot(profile, path);
    try {
      h.execute(activity); h.execute(speak("first", 200)); h.execute(speak("second", 400));
      assert.equal(h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view().time, "12:33:00");
      assert.throws(() => h.execute({ ...activity, id: "overlap" }), /clock_invalid/);
    } finally { await h.close(); }
    const h2 = await boot(profile, path);
    try {
      const clock = h2.service<WorldClockV1>(WORLD_CLOCK_V1)!;
      assert.equal(clock.view().activity!.endSecond - clock.view().second, 120);
      const r = h2.execute(speak("third", 600));
      assert.deepEqual(r.events.at(-1)?.payload, { id: "walk-library", at: 12 * 3600 + 35 * 60, unconsumedSeconds: 60 });
      assert.equal(clock.view().time, "12:35:00"); assert.equal(clock.view().activity, null);
      assert.deepEqual(h2.execute(speak("third", 600)), r); assert.equal(clock.view().time, "12:35:00");
      h2.execute(speak("after", 200)); assert.equal(clock.view().time, "12:36:00");
    } finally { await h2.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("world clock: leap day, multiple midnights, exact end markers, invalid requests unchanged", async () => {
  const h = await boot(timedWorld(base, "2024-02-28", 86390));
  try {
    const clock = h.service<WorldClockV1>(WORLD_CLOCK_V1)!;
    const r = h.execute(advance("cross", 86420));
    assert.deepEqual(r.events.filter(e => e.type === "clock.day-ended").map(e => e.payload), [{ day: 1 }, { day: 2 }]);
    assert.deepEqual(clock.view(), { second: 172810, day: 3, date: "2024-03-01", time: "00:00:10", weekday: 5, activity: null });
    assert.equal(h.service<DayClockV1>(DAY_CLOCK_V1)!.day(), 3);
    const before = h.history(); for (const n of [-1, 0, 1.5, 32 * 86400]) assert.throws(() => h.execute(advance("invalid", n)), /clock_invalid/);
    assert.deepEqual(h.history(), before);
    h.execute({ id: "day", type: "clock.next-day", payload: null }); assert.equal(clock.view().date, "2024-03-02");
  } finally { await h.close(); }
  await assert.rejects(boot(timedWorld(base, "2025-02-29")), /clock_invalid/);
});
test("world clock: replace speech duration via same contract, missing dependency rejects, unused clock optional", async () => {
  const estimator: PluginModule = { id: "fixed-speech", version: "1.1", inject: [], provides: [SPEECH_DURATION_V1], apply(ctx) { ctx.provide(SPEECH_DURATION_V1, { seconds: () => 7 }); } };
  const profile = timedWorld(base, "2025-04-08", 0, estimator), h = await boot(profile);
  try { h.execute(speak("test", 200)); assert.equal(h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view().second, 7); } finally { await h.close(); }
  await assert.rejects(boot({ ...profile, plugins: profile.plugins.filter(p => p.module !== estimator) }), /plugin_dependency_missing/);
  const h2 = await boot(base); try { assert.equal(h2.service(WORLD_CLOCK_V1), undefined); } finally { await h2.close(); }
});
