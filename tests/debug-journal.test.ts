import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startWebServer } from "../src/web-server.ts";
import { createJournal, journalCall, journalInput } from "../src/adapters/debug-journal.ts";

test("debug journal records turns, respects pause, protects settings and survives reload", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ws-journal-"));
  const app = await startWebServer({ dataDir: dir, debug: true, port: 0 });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(app.url + "/api/" + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-worldseed-debug": "journal", ...headers },
      body: JSON.stringify(body),
    });
  const command = async (op: string, data = {}) => {
    const res = await post("debug/journal", { op, ...data });
    assert.equal(res.status, 200);
    return res.json();
  };
  assert.equal(
    (await post("debug/journal", { op: "list" }, { origin: "https://other.invalid" })).status,
    403,
  );
  assert.equal((await command("status")).level, "off");
  await command("start", { level: "detail" });
  const open = await (
    await post("opening/confirm", { answers: { name: "测试", relation: "member" } })
  ).json();
  const checkpoint = await (await post("saves/checkpoint", { label: "测试" })).json();
  await command("pause");
  await post("action/interpret", { input: "PAUSED" });
  await command("resume");
  const response = await post("speak", {
    text: "图书馆见 apiKey=hideMe",
    recipients: [open.actors[0]],
    password: "doNotLog",
  });
  assert.equal(response.status, 200);
  await post("saves/load", { number: checkpoint.saved.number });
  const status = await command("stop");
  assert.equal(status.turn, 4);
  assert.ok(status.totals.calls > 0);
  const { files } = await command("list");
  assert.equal(files.length, 4);
  const rows = await Promise.all(files.map(async (file: string) => (await command("read", { file })).record));
  const i = rows.findIndex((r) => r.path === "/api/speak");
  assert.ok(rows[i].events.length > 0);
  assert.match(JSON.stringify(rows[i].calls), /图书馆见/);
  assert.doesNotMatch(JSON.stringify(rows), /PAUSED|hideMe|doNotLog/);
  assert.notEqual(rows[0].save, rows[0].afterSave);
  await command("mark", { file: files[i], note: "检查语气" });
  const restored = createJournal(join(dir, "debug-journal"));
  const list = (await restored.command({ op: "list" })) as { files: string[] };
  assert.equal(list.files.length, 5);
  assert.match(JSON.stringify(await restored.command({ op: "read", file: list.files[0] })), /检查语气/);
  await assert.rejects(restored.command({ op: "read", file: "../secret" }));
});
test("standard journal omits content, tracks reported costs and tolerates disk failure", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ws-jr-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const journal = createJournal(dir);
  await journal.command({ op: "start", level: "standard" });
  await journal.run(
    "/api/speak",
    "world",
    () => 1,
    () => 200,
    async () => {
      journalInput({ text: "private" });
      journalCall({
        mode: "remote",
        task: "character",
        input: "secret-message",
        ms: 3,
        usage: { input: 9, output: 4, cacheRead: 0, cacheWrite: 0 },
        estimate: { currency: "CNY", amount: 0.03 },
      });
    },
  );
  const { files } = (await journal.command({ op: "list" })) as { files: string[] };
  assert.equal(journal.status().totals.costs.CNY, 0.03);
  assert.doesNotMatch(
    JSON.stringify(await journal.command({ op: "read", file: files[0] })),
    /private|secret-message/,
  );
  const file = join(dir, "blocked");
  writeFileSync(file, "");
  const broken = createJournal(file);
  await broken.command({ op: "start", level: "detail" });
  await broken.run(
    "/api/wait",
    "world",
    () => 1,
    () => 200,
    async () => {},
  );
  await broken.flush();
  assert.equal(broken.status().dropped, 1);
});
