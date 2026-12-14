import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { planActivityDuration } from "../src/adapters/activity-clock.ts";
import { depart, finishJourney, speakHere } from "../src/adapters/place-travel.ts";
import type { PluginModule, WorldProfile } from "../src/sdk/index.ts";
import { PLACES_V1, PASSAGES_V1, PLACE_CONTEXT_V1, type PlacesV1, type PassagesV1 } from "../src/sdk/services/places.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";
import { TRAVEL_V1, type TravelV1 } from "../src/sdk/services/timed-action.ts";
import { CONTEXT_V1, type ContextSourceV1, type ContextV1 } from "../src/sdk/services/context.ts";
import { places, type PlaceConfig } from "../src/plugins/places/index.ts";
import { placeContext } from "../src/plugins/place-context/index.ts";
import { NAVIGATION_COMPLETION_V1, placeNavigation } from "../src/plugins/navigation/timed.ts";
import { piDecision } from "../src/plugins/decision-pi/index.ts";
import { calendarCampus } from "../src/worlds/calendar-campus.ts";
import { placeCampus, campusPlaces } from "../src/worlds/place-campus.ts";

type Host = Awaited<ReturnType<typeof boot>>;
const club = "侍奉部活动室";
const paths = (h: Host) => h.service<PassagesV1>(PASSAGES_V1)!;
const view = (h: Host) => h.service<LocationV1>(LOCATION_V1)!.view();
const now = (h: Host) => h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view();
const wait = (h: Host, seconds: number) => h.execute({ id: "wait-" + now(h).second, type: "clock.advance", payload: { seconds } });
async function go(h: Host, to: string) { await depart(h, to); await finishJourney(h); }
function change(provider: PluginModule, entry: WorldProfile["plugins"][number]): WorldProfile {
  return { ...placeCampus, plugins: placeCampus.plugins.map(p => p.module === provider ? entry : p) };
}

test("templates, overrides and reachable exits use arrival time, including the exact opening minute", async () => {
  const h = await boot(placeCampus);
  try {
    assert.deepEqual(view(h).exits, ["校门口", "图书馆"]);
    assert.throws(() => depart(h, club), /place_closed/);
    assert.throws(() => depart(h, "别处"), /destination_unreachable/);
    assert.throws(() => h.execute({ id: "jump", type: "move.go", payload: { destination: club } }), /command_unavailable/);
    assert.deepEqual(h.history(), []);
    wait(h, 6 * 3600 + 29 * 60 - 1);
    assert.throws(() => depart(h, club), /place_closed/);
    wait(h, 1);
    assert.deepEqual(view(h).exits, ["校门口", club, "图书馆"]);
    await go(h, club);
    assert.equal(now(h).time, "15:30:00");
    assert.equal(paths(h).current()!.zone, "特别教学楼");
    assert.match(paths(h).current()!.description, /茶具/);
    assert.throws(() => depart(h, "图书馆"), /destination_unreachable/);
    await go(h, "走廊");
    wait(h, 29 * 60);
    assert.ok(view(h).exits.includes("美术部活动室"));
  } finally { await h.close(); }
});

test("departure enforces closing time inside the atomic group even if a caller bypasses the forecast", async () => {
  const h = await boot(placeCampus);
  try {
    wait(h, 9 * 3600 - 61);
    assert.equal(h.service<TravelV1>(TRAVEL_V1)!.duration(club), 60);
    const before = h.history();
    const start = { id: "trip", label: "步行", seconds: 60, completionService: NAVIGATION_COMPLETION_V1 };
    const { steps } = planActivityDuration(h, 1, 1, start);
    steps.push({ mode: "sync", type: "move.depart", payload: { id: "trip", destination: club, companion: null } });
    const plan = h.prepareGroup({ id: "forced", steps });
    assert.equal(plan.kind, "ready");
    assert.throws(() => h.executeGroup(plan.ticket, [null, null]), /place_closed/);
    assert.deepEqual(h.history(), before);
    assert.equal(now(h).activity, null);
    assert.equal(now(h).time, "17:58:59");
    wait(h, 1);
    assert.ok(!view(h).exits.includes(club));
    assert.throws(() => depart(h, club), /place_closed/);
  } finally { await h.close(); }
});

test("festival hours, midnight egress, compensatory holiday and next weekday reset", async () => {
  const h = await boot(placeCampus);
  try {
    wait(h, 86400);
    const rooms = paths(h).paths().filter(p => p.destination.endsWith("活动室"));
    assert.deepEqual(rooms.map(p => p.arrival.hours), ["09:00-16:00", "09:00-16:00"]);
    await go(h, club);
    wait(h, 15 * 3600 - 90);
    const exit = paths(h).paths()[0];
    assert.equal(exit.arrival.date, "2025-09-21");
    assert.equal(exit.arrival.status, "closed-day");
    assert.equal(exit.allowed, true);
    await go(h, "走廊");
    assert.deepEqual(view(h).exits, ["校门口"]);
    await go(h, "校门口");
    assert.throws(() => depart(h, "走廊"), /place_closed/);
    wait(h, 86400 + 9 * 3600);
    assert.equal(now(h).date, "2025-09-22");
    assert.deepEqual(view(h).exits, []);
    wait(h, 86400);
    await go(h, "走廊");
    assert.deepEqual(view(h).exits, ["校门口", "图书馆"]);
  } finally { await h.close(); }
});

test("SQLite restores a pending trip, does not reveal the destination early and charges only once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-places-"));
  const file = join(dir, "world.sqlite");
  try {
    const h = await boot(placeCampus, file);
    try { await depart(h, "图书馆"); } finally { await h.close(); }
    const loaded = await boot(placeCampus, file);
    try {
      assert.equal(paths(loaded).current(), null);
      assert.deepEqual(paths(loaded).paths(), []);
      assert.deepEqual(loaded.service<TravelV1>(TRAVEL_V1)!.visible(), []);
      await finishJourney(loaded);
      assert.equal(now(loaded).time, "09:02:00");
      assert.equal(view(loaded).location, "图书馆");
      assert.deepEqual(loaded.service<TravelV1>(TRAVEL_V1)!.visible(), ["管理员"]);
      await assert.rejects(finishJourney(loaded), /travel_not_active/);
      assert.equal(loaded.history().filter(e => e.type === "move.arrived").length, 1);
    } finally { await loaded.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("invalid hours, references, unknown fields, trapped rooms and disconnected exits reject at boot", async () => {
  const invalid: ((config: PlaceConfig) => void)[] = [
    c => c.templates.club.hours = "19:00-08:00",
    c => c.templates.club.special!.hours = "09:00-24:30",
    c => c.places[club].template = "missing",
    c => Object.assign(c.places[club], { hour: "09:00" }),
    c => delete c.places[club].exitTo,
    c => c.places.走廊.exitTo = club,
    c => c.places[club].exitTo = "校门口",
    c => delete c.places.图书馆,
  ];
  for (const mutate of invalid) {
    const config = structuredClone(campusPlaces);
    mutate(config);
    await assert.rejects(boot(change(places, { module: places, config })), /place_(config_invalid|exit_unreachable|unknown)/);
  }
});

test("offline Pi receives a short local description and today's public calendar, never the map or other rooms", async t => {
  const faux = fauxProvider({ provider: "place-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  const prompts: string[] = [];
  faux.setResponses([1, 2].map(() => request => {
    prompts.push(String(request.messages[0].content));
    return fauxAssistantMessage(JSON.stringify({ capability: "dialogue.speak.v1", args: { text: "你好。" } }));
  }));
  const adapter = placeCampus.plugins.find(p => p.module.id === "decision-v1-adapter")!;
  const h = await boot(change(adapter.module, { module: piDecision({ provider: faux.provider, mode: "offline" }, true),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" } }));
  try {
    const source = h.service<ContextSourceV1>(PLACE_CONTEXT_V1)!;
    assert.deepEqual(source.read({ scope: "public" }), []);
    assert.deepEqual(source.read({ scope: "actor", location: "图书馆", actorId: "管理员", visibleCharacterIds: ["管理员"], playerText: "" }), []);
    assert.deepEqual(source.read({ scope: "actor", location: "走廊", actorId: "管理员", visibleCharacterIds: ["管理员"], playerText: "" }), []);
    for (const actor of ["同桌", "管理员"]) {
      if (actor === "管理员") await go(h, "图书馆");
      const before = now(h).second;
      const result = await speakHere(h, actor, "你好");
      assert.ok(now(h).second > before);
      assert.ok(result.receipt.events.some(e => e.type === "talk.spoke"));
    }
    assert.match(prompts[0], /走廊尽头/);
    assert.doesNotMatch(prompts[0], /还书台|管理员/);
    assert.match(prompts[1], /还书台/);
    assert.doesNotMatch(prompts[1], /走廊尽头/);
    for (const prompt of prompts) {
      assert.match(prompt, /正常上课/);
      assert.doesNotMatch(prompt, /调色板|茶具|schoolOpen|exitTo|festival/);
      const fragments = prompt.split("\n").filter(s => s.includes(PLACE_CONTEXT_V1));
      assert.equal(fragments.length, 1);
      const line = JSON.parse(fragments[0]);
      assert.equal(line.stability, "dynamic");
      assert.ok(line.text.length <= 160);
      t.diagnostic(line.text + " | text " + line.text.length + ", JSONL " + (fragments[0].length + 1));
    }
  } finally { await h.close(); }
});

test("optional place providers allow cold replacement, version bumps and fail on missing declarations", async () => {
  const old = await boot(calendarCampus);
  try {
    assert.equal(old.service(PLACES_V1), undefined);
    old.execute({ id: "go", type: "move.go", payload: { destination: "图书馆" } });
  } finally { await old.close(); }
  for (const provider of [places, placeNavigation, placeContext]) {
    const entry = placeCampus.plugins.find(e => e.module === provider)!;
    await assert.rejects(boot({ ...placeCampus, plugins: placeCampus.plugins.filter(p => p !== entry) }), /plugin_dependency_missing/);
    await assert.rejects(boot(change(provider, { ...entry, module: { ...provider, apply() {} } })), /declared_service_missing/);
    const h = await boot(change(provider, { ...entry, module: { ...provider, version: provider === placeNavigation ? "3.2.1" : "1.0.1" } }));
    try { await go(h, "图书馆"); assert.equal(view(h).location, "图书馆"); } finally { await h.close(); }
  }
  const alternate: PluginModule = { id: "alternate", version: "1.0.0", inject: [], provides: [PLACES_V1],
    apply(ctx) {
      ctx.provide(PLACES_V1, { exitOf: () => null, at: id => ({ id, date: "2025-09-19", time: "09:00:00",
        zone: "替代楼", description: "开放测试", status: "open", hours: "00:00-24:00" }) } satisfies PlacesV1);
    } };
  const open = await boot(change(places, { module: alternate, config: null }));
  try { await go(open, club); assert.equal(paths(open).current()!.zone, "替代楼"); } finally { await open.close(); }
  const other: PluginModule = { id: "other-source", version: "1.0.0", inject: [], provides: [PLACE_CONTEXT_V1],
    apply(ctx) {
      ctx.provide(PLACE_CONTEXT_V1, { read: q => q.scope === "actor" ? [{ id: "other", revision: "1", text: "替代场景",
        stability: "dynamic", audience: { kind: "actor", actorId: q.actorId }, priority: 10, required: false }] : [] } satisfies ContextSourceV1);
    } };
  const host = await boot(change(placeContext, { module: other, config: null }));
  try {
    const built = host.service<ContextV1>(CONTEXT_V1)!.build({ self: { id: "同桌", profile: "" }, scene: { location: "走廊",
      visibleCharacterIds: ["同桌"] }, playerText: "你好", recentPublicDialogue: [] }, []);
    assert.match(built.prompt, /替代场景/);
  } finally { await host.close(); }
});

test("a different passage provider works with the same actor-scoped context and no campus rules", async () => {
  const other: PluginModule = { id: "independent-passages", version: "1.0.0", inject: [], provides: [PASSAGES_V1, TRAVEL_V1],
    apply(ctx) {
      ctx.provide(PASSAGES_V1, {
        current: () => ({ id: "站台", zone: "东站", description: "雨水落在顶棚上。", date: "2026-01-01", time: "12:00:00",
          hours: "00:00-24:00", status: "open" }), paths: () => [],
      } satisfies PassagesV1);
      ctx.provide(TRAVEL_V1, { visible: () => ["乘客"], route: () => null, duration() { throw Error("destination_unreachable"); } } satisfies TravelV1);
    } };
  const h = await boot({ id: "station", plugins: [{ module: other, config: null }, { module: placeContext, config: null }] });
  try {
    const result = h.service<ContextSourceV1>(PLACE_CONTEXT_V1)!.read({ scope: "actor", location: "站台",
      actorId: "乘客", visibleCharacterIds: ["乘客"], playerText: "" });
    assert.match(result[0].text, /东站.*雨水/);
    assert.equal(result[0].required, false);
  } finally { await h.close(); }
});

test("managed CLI explains rejected moves and restores the exact room and time", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-places-cli-"));
  try {
    const r = spawnSync(process.execPath, [resolve("src/cli.ts"), "place-campus", "--saves"], {
      cwd: dir, input: "move 侍奉部活动室\nwait 23340\nmove 侍奉部活动室\nsave 茶会\nmove 走廊\nload 2\nlook\nmove 走廊\ntalk 同桌 你好\nquit\n",
      encoding: "utf8", timeout: 20000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /可以看看门口的开放时间/);
    assert.match(r.stdout, /抵达时关闭，15:30-18:00，未出发。[\s\S]*15:30:00 特别教学楼 · 侍奉部活动室[\s\S]*15:31:00 特别教学楼 · 走廊[\s\S]*15:30:00 特别教学楼 · 侍奉部活动室/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
