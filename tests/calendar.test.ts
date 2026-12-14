import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { runTurn } from "../src/adapters/turn.ts";
import { calendar, type CalendarConfig } from "../src/plugins/calendar/index.ts";
import { calendarContext } from "../src/plugins/calendar-context/index.ts";
import { contextBuilder } from "../src/plugins/context-builder/index.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import type { PluginModule, WorldProfile } from "../src/sdk/index.ts";
import { WORLD_CALENDAR_V1, CALENDAR_CONTEXT_V1, type WorldCalendarV1 } from "../src/sdk/services/calendar.ts";
import { CONTEXT_V1, type ContextV1, type ContextSourceV1 } from "../src/sdk/services/context.ts";
import { TURN_V1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { campusCalendar, calendarCampus, withCalendar } from "../src/worlds/calendar-campus.ts";
import { campus } from "../src/worlds/profiles.ts";
import { cifCampus } from "../src/worlds/cif-campus.ts";

const clock = calendarCampus.plugins.filter(p => p.module.id === "day-clock" || p.module.id === "speech-duration");
const fixture = (config: CalendarConfig) => withCalendar({ id: "test", plugins: clock }, config);
const observation = { self: { id: "同桌", profile: "" }, scene: { location: "教室", visibleCharacterIds: ["同桌"] },
  playerText: "今天有什么安排", recentPublicDialogue: [] };
const bindings = [{ service: CALENDAR_CONTEXT_V1, scope: "public" as const }];
const builder = (dynamicChars = 1000) => ({ module: contextBuilder(bindings), config: { sources: bindings, dynamicChars } });

test("calendar resolves sparse overrides without advancing the world or leaking mutable data", async () => {
  const host = await boot(calendarCampus);
  try {
    const cal = host.service<WorldCalendarV1>(WORLD_CALENDAR_V1)!;
    const friday = cal.today();
    assert.equal(friday.date, "2025-09-19");
    assert.deepEqual(friday.flags, { schoolOpen: true, classes: true });
    const festival = cal.on("2025-09-20");
    assert.equal(festival.weekday, 6);
    assert.deepEqual(festival.flags, { schoolOpen: true, classes: false });
    assert.deepEqual(festival.activities.map(a => a.time), ["09:30", "14:00"]);
    festival.flags.classes = true;
    festival.activities[0].title = "改写";
    assert.equal(cal.on(festival.date).flags.classes, false);
    assert.equal(cal.on(festival.date).activities[0].title, "操场开幕式");
    assert.equal(cal.on("2025-09-21").weekday, 0);
    assert.equal(cal.on("2025-09-21").flags.schoolOpen, false);
    assert.equal(cal.on("2025-09-22").template, "rest");
    assert.equal(cal.on("2025-09-23").template, "school");
    assert.equal(cal.on("2024-02-29").weekday, 4);
    assert.throws(() => cal.on("2025-02-29"), /calendar_date_invalid/);
    assert.deepEqual(cal.today(), friday);
    assert.deepEqual(host.history(), []);
  } finally { await host.close(); }
});

test("weekly ranges are inclusive, first match wins, and independent activities do not open campus", async () => {
  const config = structuredClone(campusCalendar);
  config.weekly.unshift({ weekdays: [1, 2, 3, 4, 5], startDate: "2025-12-31", endDate: "2026-01-02", template: "rest" });
  config.activities.push({ id: "online", date: "2026-01-01", title: "线上拜年", public: true, time: "12:00" });
  const host = await boot(fixture(config));
  try {
    const cal = host.service<WorldCalendarV1>(WORLD_CALENDAR_V1)!;
    assert.equal(cal.on("2025-12-30").template, "school");
    for (const date of ["2025-12-31", "2026-01-01", "2026-01-02"]) assert.equal(cal.on(date).template, "rest");
    assert.equal(cal.on("2026-01-01").activities.length, 1);
    assert.equal(cal.on("2026-01-05").template, "school");
  } finally { await host.close(); }
});

test("invalid calendar definitions reject on mount", async () => {
  const cases: ((c: CalendarConfig) => void)[] = [
    c => c.templates.push(c.templates[0]), c => c.weekly[0].weekdays.push(7),
    c => Object.assign(c.weekly[0], { startDate: "2026-01-01", endDate: "2025-01-01" }),
    c => c.exceptions.push(c.exceptions[0]), c => c.exceptions[0].template = "other",
    c => c.exceptions[0].date = "2025-04-31", c => c.activities[0].time = "24:00",
    c => c.activities.push(c.activities[0]), c => Object.assign(c.activities[0], { public: "false" }),
    c => Object.assign(c.exceptions[0], { flgas: {} }),
  ];
  for (const mutate of cases) {
    const config = structuredClone(campusCalendar);
    mutate(config);
    await assert.rejects(boot(fixture(config)), /calendar(_date)?_invalid/);
  }
});

test("calendar CLI forecasts without advancing, rolls over at midnight and restores a managed snapshot", () => {
  const dir = mkdtempSync(join(tmpdir(), "world-calendar-"));
  const play = (input: string) => {
    const r = spawnSync(process.execPath, [resolve("src/cli.ts"), "calendar-campus", "--saves"],
      { cwd: dir, input: input + "\nquit\n", encoding: "utf8", timeout: 20000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  try {
    const output = play("calendar 2025-09-22\ncalendar\nwait 53999\ncalendar\nwait 1\ncalendar\nsave 祭典\nwait 86400\nwait 86400\ncalendar");
    assert.match(output, /周一 校园祭补休[\s\S]*周五 正常上课[\s\S]*23:59:59[\s\S]*周五 正常上课[\s\S]*00:00:00[\s\S]*周六 校园祭[\s\S]*图书馆换书会[\s\S]*周一 校园祭补休/);
    assert.match(play("calendar\nload 2\ncalendar"), /周一 校园祭补休[\s\S]*周六 校园祭/);
    assert.match(play("calendar"), /周六 校园祭/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("calendar and public context can be omitted, replaced and independently upgraded", async () => {
  const plain = await boot(campus);
  try {
    assert.equal(plain.service(WORLD_CALENDAR_V1), undefined);
    plain.execute({ id: "move", type: "move.go", payload: { destination: "图书馆" } });
  } finally { await plain.close(); }
  const profile = { id: "check", plugins: [...calendarCampus.plugins, builder()] };
  for (const provider of [calendar, calendarContext]) {
    await assert.rejects(boot({ ...profile, plugins: profile.plugins.filter(p => p.module !== provider) }), /plugin_dependency_missing/);
    const replace = (module: PluginModule): WorldProfile => ({ ...profile,
      plugins: profile.plugins.map(p => p.module === provider ? { ...p, module } : p) });
    await assert.rejects(boot(replace({ ...provider, apply() {} })), /declared_service_missing/);
    const upgraded = await boot(replace({ ...provider, version: "1.1.0" }));
    try {
      assert.match(upgraded.service<ContextV1>(CONTEXT_V1)!.build(observation, []).prompt, /正常上课/);
    } finally { await upgraded.close(); }
    const alt: PluginModule = { id: "alternative", version: "1.0.0", inject: [], provides: provider.provides,
      apply(ctx) {
        if (provider === calendar) {
          const on = (date: string) => ({ date, weekday: 5, template: "other", label: "替代安排", flags: {}, activities: [] });
          ctx.provide(WORLD_CALENDAR_V1, { today: () => on("2025-09-19"), on } satisfies WorldCalendarV1);
        } else {
          ctx.provide(CALENDAR_CONTEXT_V1, { read: () => [{ id: "other", revision: "1", audience: { kind: "public" },
            stability: "dynamic", required: false, priority: 35, text: "替代安排" }] } satisfies ContextSourceV1);
        }
      } };
    const host = await boot(replace(alt));
    try {
      assert.match(host.service<ContextV1>(CONTEXT_V1)!.build(observation, []).prompt, /替代安排/);
    } finally { await host.close(); }
  }
  await assert.rejects(boot(withCalendar(campus, campusCalendar)), /plugin_dependency_missing/);
});

test("the calendar fragment yields to mandatory input and never changes stable context", async () => {
  const normal = await boot({ ...calendarCampus, plugins: [...calendarCampus.plugins, builder()] });
  let tailLength: number;
  try {
    const build = () => normal.service<ContextV1>(CONTEXT_V1)!.build(observation, []);
    const initial = build();
    assert.doesNotMatch(initial.stablePrefix, /正常上课/);
    normal.execute({ id: "skip", type: "clock.advance", payload: { seconds: 86400 } });
    const second = build();
    assert.equal(initial.stablePrefix, second.stablePrefix);
    assert.match(second.prompt, /周六 校园祭/);
    tailLength = second.prompt.trimEnd().split("\n").at(-1)!.length + 1;
  } finally { await normal.close(); }
  const small = await boot({ ...calendarCampus, plugins: [...calendarCampus.plugins, builder(tailLength)] });
  try {
    const built = small.service<ContextV1>(CONTEXT_V1)!.build(observation, []);
    assert.equal(built.omitted, 1);
    assert.match(built.prompt, /今天有什么安排/);
    assert.doesNotMatch(built.prompt, /正常上课/);
  } finally { await small.close(); }
});

test("offline Pi sees only today's public plans, at most two, with existing CIF intact", async t => {
  const config = structuredClone(campusCalendar);
  config.activities.reverse();
  config.activities.push(
    { id: "private", date: "2025-09-20", time: "08:00", title: "私下约定", public: false },
    { id: "hidden", date: "2025-09-20", time: "07:00", title: "未公布事项" },
    { id: "third", date: "2025-09-20", time: "17:30", title: "第三项", public: true });
  const prompts: string[] = [];
  const faux = fauxProvider({ provider: "calendar-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses([0, 1].map(() => request => {
    prompts.push(String(request.messages[0].content));
    return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "我看一下。" } }));
  }));
  const base = cifCampus({ module: piDecision({ provider: faux.provider, mode: "offline" }, true),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" } });
  const host = await boot(withCalendar({ ...base, plugins: [...clock, ...base.plugins] }, config));
  try {
    for (const id of ["fri", "sat"]) {
      if (id === "sat") host.execute({ id: "advance", type: "clock.advance", payload: { seconds: 86400 } });
      const result = await runTurn(host, host.service<TurnV1>(TURN_V1)!, { id, actors: ["同桌"], text: observation.playerText });
      assert.equal(result.failure, undefined);
    }
    assert.equal(prompts.length, 2);
    assert.match(prompts[0], /周五 正常上课/);
    assert.doesNotMatch(prompts[0], /校园祭|开幕式|换书会/);
    assert.match(prompts[1], /周六 校园祭.*计划 09:30 操场开幕式.*计划 14:00 图书馆换书会/);
    for (const prompt of prompts) {
      assert.match(prompt, /真诚和互相帮助/);
      assert.doesNotMatch(prompt, /私下约定|未公布事项|第三项|补休|festival-opening|schoolOpen/);
      const lines = prompt.split("\n").filter(line => line.includes(CALENDAR_CONTEXT_V1));
      assert.equal(lines.length, 1);
      const text = JSON.parse(lines[0]).text;
      assert.ok(text.length <= 160);
      t.diagnostic(text + " | text " + text.length + ", JSONL " + (lines[0].length + 1));
    }
  } finally { await host.close(); }
});
