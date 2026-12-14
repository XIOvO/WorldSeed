import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { boot } from "../src/host/boot.ts";
import { attemptPassage, finishJourney } from "../src/adapters/place-travel.ts";
import { discover } from "../src/adapters/inventory.ts";
import { planActivityDuration } from "../src/adapters/activity-clock.ts";
import { placeCampus } from "../src/worlds/place-campus.ts";
import { inventoryCampus } from "../src/worlds/inventory-campus.ts";
import { withPassageReview, withPiPassageReview } from "../src/worlds/passage-review.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { PASSAGE_REVIEW_V1, NAVIGATION_COMPLETION_V1, REVIEWED_DEPARTURE,
  type PassageRequest, type PassageReviewerV1, type PassageVerdict } from "../src/sdk/services/passage-review.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import { TRAVEL_V1, type TravelV1 } from "../src/sdk/services/timed-action.ts";
import { PASSAGES_V1, type PassagesV1 } from "../src/sdk/services/places.ts";

type Host = Awaited<ReturnType<typeof boot>>;
const club = "侍奉部活动室";
const now = (h: Host) => h.service<WorldClockV1>(WORLD_CLOCK_V1)!.view();
const location = (h: Host) => h.service<LocationV1>(LOCATION_V1)!.current();
const wait = (h: Host, seconds: number) => h.execute({ id: "wait-" + now(h).second, type: "clock.advance", payload: { seconds } });
const allow: PassageVerdict = { decision: "allow", reason: "可尝试进入", usedItemIds: [] };
function provider(review: PassageReviewerV1["review"], version = "1.0.0"): PluginModule {
  return { id: "review-fixture", version, inject: [], provides: [PASSAGE_REVIEW_V1],
    apply(ctx) { ctx.provide(PASSAGE_REVIEW_V1, { review } satisfies PassageReviewerV1); } };
}
function profile(review: PassageReviewerV1["review"]) {
  return withPassageReview(placeCampus, { module: provider(review), config: null });
}

test("ordinary movement, after-hours egress and unreachable destinations never call the reviewer", async () => {
  let calls = 0;
  const h = await boot(profile(async () => { calls++; return allow; }));
  try {
    await assert.rejects(attemptPassage(h, "远处"), /destination_unreachable/);
    wait(h, 6 * 3600 + 29 * 60);
    await attemptPassage(h, club);
    await finishJourney(h);
    assert.equal(now(h).time, "15:30:00");
    wait(h, 5 * 3600);
    await attemptPassage(h, "走廊");
    await finishJourney(h);
    await attemptPassage(h, "校门口");
    await finishJourney(h);
    assert.equal(location(h), "校门口");
    assert.equal(calls, 0);
  } finally { await h.close(); }
});

test("offline Pi sees only referenced carried items, one permission changes neither the schedule nor the inventory", async () => {
  const requests: PassageRequest[] = [];
  const faux = fauxProvider({ provider: "access-faux", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  faux.setResponses([request => {
    requests.push(JSON.parse(String(request.messages[0].content)));
    return fauxAssistantMessage(JSON.stringify({ ...allow, usedItemIds: ["key"] }));
  }, request => {
    requests.push(JSON.parse(String(request.messages[0].content)));
    return fauxAssistantMessage(JSON.stringify({ decision: "clarify", reason: "先确认活动是否还在继续。", usedItemIds: [] }));
  }]);
  const h = await boot(withPiPassageReview(inventoryCampus, { provider: faux.provider, mode: "offline" }, "fixture"));
  try {
    wait(h, 9 * 3600 + 1800);
    await discover(h, "key", "活动室钥匙");
    await discover(h, "letter", "未寄出的信");
    h.execute({ id: "pack", type: "items.act", payload: { action: "pack", id: "key", target: "bag" } });
    assert.equal((await attemptPassage(h, club, "用 @key 进去取落下的书")).decision, "allow");
    assert.equal(requests[0].arrival.time, "18:31:00");
    assert.deepEqual(requests[0].carried, [{ id: "key", name: "活动室钥匙" }]);
    assert.doesNotMatch(JSON.stringify(requests), /未寄出|茶具|管理员|还书台/);
    await finishJourney(h);
    assert.equal(now(h).time, "18:31:00");
    assert.equal(location(h), club);
    assert.equal(h.service<PassagesV1>(PASSAGES_V1)!.current()!.status, "outside-hours");
    await attemptPassage(h, "走廊"); await finishJourney(h);
    h.execute({ id: "drop", type: "items.act", payload: { action: "drop", id: "bag" } });
    const before = h.history();
    assert.equal((await attemptPassage(h, club, "用 @key 开门")).decision, "clarify");
    assert.equal(requests.length, 1);
    assert.equal((await attemptPassage(h, club, "我说我有活动室钥匙")).decision, "clarify");
    assert.deepEqual(requests[1].carried, []);
    assert.deepEqual(h.history(), before);
  } finally { await h.close(); }
});

test("denial, missing evidence, malformed replies and reviewer outages do not charge time or create facts", async () => {
  const replies: PassageReviewerV1["review"][] = [
    async () => ({ ...allow, decision: "deny" }),
    async () => ({ ...allow, decision: "clarify" }),
    async () => ({ ...allow, usedItemIds: ["missing"] }),
    async () => ({ ...allow, destination: "校门口" }),
    async () => { throw Error("model_unavailable"); },
  ];
  const h = await boot(profile((req, signal) => replies.shift()!(req, signal)));
  try {
    assert.equal((await attemptPassage(h, club)).decision, "deny");
    assert.equal((await attemptPassage(h, club)).decision, "clarify");
    await assert.rejects(attemptPassage(h, club), /passage_review_invalid/);
    await assert.rejects(attemptPassage(h, club), /passage_review_invalid/);
    await assert.rejects(attemptPassage(h, club), /model_unavailable/);
    assert.deepEqual(h.history(), []);
    assert.equal(now(h).activity, null);
    assert.equal(location(h), "走廊");
  } finally { await h.close(); }
});

test("revoked, stale or forged approvals cannot start travel or leave an orphaned clock activity", async () => {
  const abort = new AbortController();
  let round = 0;
  const h = await boot(profile(async () => {
    if (round++ === 0) abort.abort();
    else wait(h, 1);
    return allow;
  }));
  try {
    await assert.rejects(attemptPassage(h, club, "", abort.signal), /abort/i);
    await assert.rejects(attemptPassage(h, club), /prepared_stale/);
    assert.equal(now(h).activity, null);
    assert.equal(now(h).time, "09:00:01");
    assert.throws(() => h.execute({ id: "fake", type: REVIEWED_DEPARTURE, payload: { destination: club } }), /command_unavailable/);
    assert.throws(() => h.execute({ id: "fake2", type: "move.depart",
      payload: { id: "fake", destination: club, companion: null, allow: true } }), /place_closed/);
    const { steps } = planActivityDuration(h, 0, 0, { id: "bad", label: "trip", seconds: 60, completionService: NAVIGATION_COMPLETION_V1 });
    steps.push({ type: REVIEWED_DEPARTURE, mode: "prepared", payload: { id: "bad", origin: "走廊", destination: club,
      seconds: 60, date: "2025-09-19", time: "09:01:00", status: "outside-hours" } });
    const group = h.prepareGroup({ id: "bad", steps });
    assert.equal(group.kind, "ready");
    assert.throws(() => h.executeGroup(group.ticket, [null, "allow"]), /passage_review_stale/);
    assert.equal(now(h).activity, null);
    assert.equal(h.history().length, 1);
  } finally { await h.close(); }
});

test("a cross-midnight decision uses the arrival calendar and the saved trip can finish without another review", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-passages-"));
  const path = join(dir, "world.sqlite");
  const requests: PassageRequest[] = [];
  const world = profile(async r => { requests.push(r); return allow; });
  try {
    const h = await boot(world, path);
    try {
      wait(h, 15 * 3600 - 30);
      await attemptPassage(h, club, "提前布置展台");
      assert.equal(requests[0].arrival.date, "2025-09-20");
      assert.match(requests[0].day, /校园祭/);
      assert.equal(requests[0].publicPlans.length, 2);
    } finally { await h.close(); }
    const loaded = await boot(world, path);
    try {
      assert.equal(loaded.service<TravelV1>(TRAVEL_V1)!.route()!.to, club);
      await finishJourney(loaded);
      assert.equal(location(loaded), club);
      assert.equal(now(loaded).time, "00:00:30");
      assert.equal(requests.length, 1);
    } finally { await loaded.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CLI requires explicit credentials, isolates the review save and handles regular routes without a model request", () => {
  const dir = mkdtempSync(join(tmpdir(), "ws-review-cli-"));
  try {
    const run = (key: string) => spawnSync(process.execPath, [resolve("src/cli.ts"), "inventory-campus", "--review", "--saves"], {
      cwd: dir, encoding: "utf8", timeout: 20000, input: "look\nmove 图书馆\nquit\n",
      env: { ...process.env, WORLDSEED_PASSAGE_KEY: key, WORLDSEED_PASSAGE_MODEL: "deepseek-v4-flash" },
    });
    const absent = run("");
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /WORLDSEED_PASSAGE_KEY/);
    const result = run("offline-routing-fixture");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /inventory-campus-review/);
    assert.match(result.stdout, /侍奉部活动室 60秒 09:01:00抵达 需情境判断/);
    assert.match(result.stdout, /09:02:00 主楼 · 图书馆/);
    assert.doesNotMatch(result.stdout + result.stderr, /offline-routing-fixture/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("reviewer is optional for legacy worlds, required for reviewed navigation and independently swappable", async () => {
  const base = await boot(placeCampus);
  try {
    assert.equal((await attemptPassage(base, club)).decision, "clarify");
    assert.equal(base.history().length, 0);
  } finally { await base.close(); }
  const world = profile(async () => allow);
  await assert.rejects(boot({ ...world, plugins: world.plugins.filter(p => p.module.id !== "review-fixture") }), /plugin_dependency_missing/);
  await assert.rejects(boot(withPassageReview(placeCampus, { module: { ...provider(async () => allow), apply() {} }, config: null })),
    /declared_service_missing/);
  const h = await boot(withPassageReview(placeCampus, { module: provider(async () => allow, "1.2.0"), config: null }));
  try { await attemptPassage(h, club); await finishJourney(h); assert.equal(location(h), club); }
  finally { await h.close(); }
});
