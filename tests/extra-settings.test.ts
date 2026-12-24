import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settingsFor, settingsReview, validateSettings } from "../src/adapters/extra-settings.ts";
import { reviewStart } from "../src/adapters/scene-review.ts";
import { startWebServer } from "../src/web-server.ts";

const cast = ["甲", "乙"];
const rows = [
  { kind: "fact", text: "每周四休息", knownBy: ["*"] },
  { kind: "fact", text: "有秘密约定", knownBy: ["甲"] },
  { kind: "fact", text: "只有玩家知道", knownBy: [] },
  { kind: "wish", text: "希望开局相遇", knownBy: [] },
];
test("one GM input separates private facts, public facts and requests", async () => {
  const extra = "我和甲有秘密约定。这里每周四休息。希望开局相遇。";
  const reviewed = await reviewStart(
    { extra, cast, fields: [], date: "2016-04-11", time: "15:30:00", location: "教室" },
    "model",
    async (system, data) => {
      assert.equal(JSON.parse(data).extra, extra);
      assert.match(system, /knownBy/);
      return { profile: "学生", scene: "上课了", settings: rows, conflicts: ["日期冲突"] };
    },
    new AbortController().signal,
  );
  assert.deepEqual(reviewed.settings, rows);
  assert.deepEqual(reviewed.conflicts, ["日期冲突"]);
  const saved = { "opening-settings": JSON.stringify(reviewed.settings) };
  assert.deepEqual(settingsFor(saved, "甲")?.facts, ["每周四休息", "有秘密约定"]);
  assert.deepEqual(settingsFor(saved, "乙")?.facts, ["每周四休息"]);
  assert.equal(settingsFor(saved, "甲")?.wishes, undefined);
  assert.deepEqual(settingsFor(saved)?.wishes, ["希望开局相遇"]);
  assert.equal(settingsFor({}), undefined);
});
test("invalid audience and malformed GM replies fail closed", () => {
  for (const row of [
    { ...rows[0], knownBy: ["丙"] },
    { ...rows[0], knownBy: ["*", "甲"] },
    { ...rows[3], knownBy: ["*"] },
  ])
    assert.throws(() => validateSettings([row], cast), /extra_settings_invalid/);
  const review = settingsReview("原文", cast, { settings: [{ kind: "fact", text: "私密" }] });
  assert.equal(review.settings?.[0].kind, "wish");
  assert.equal(settingsFor({ "opening-settings": JSON.stringify(review.settings) }, "乙"), undefined);
});
test("web opening keeps the original apart from edited settings across restarts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ws-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const start = () =>
    startWebServer({ dataDir: dir, host: "127.0.0.1", port: 0, assetsDir: null, game2Dir: null });
  let server = await start();
  const request = async (path: string, body?: unknown) => {
    const res = await fetch(
      server.url + "/api/" + path,
      body
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : undefined,
    );
    const result = await res.json();
    assert.equal(res.status, 200, JSON.stringify(result).slice(0, 140));
    return result;
  };
  try {
    const answers = { name: "测试", "extra-settings": "秘密原文" };
    const review = await request("opening/review", { answers, mode: "offline" });
    assert.equal(review.settings[0].kind, "wish");
    assert.ok(!review.profile.includes("秘密原文"));
    review.settings = [{ kind: "fact", knownBy: [review.cast[0]], text: "已核对事实" }];
    await request("opening/confirm", { answers, save: review.save, review });
    await server.close();
    server = await start();
    const stored = (await request("state")).opening.current.answers;
    assert.equal(stored["extra-settings"], "秘密原文");
    assert.deepEqual(settingsFor(stored, review.cast[0])?.facts, ["已核对事实"]);
    assert.equal(settingsFor(stored, review.cast[1]), undefined);
  } finally {
    await server.close();
  }
});
