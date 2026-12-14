import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { boot } from "../src/host/boot.ts";
import { campus, village } from "../src/worlds/profiles.ts";
import { createSaveManager } from "../src/adapters/save-manager.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import type { WorldProfile } from "../src/sdk/index.ts";

function folder() {
  const dir = mkdtempSync(join(tmpdir(), "worldseed-slots-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
function fixture(t: TestContext) {
  const { dir, cleanup } = folder(), m = createSaveManager(dir, campus, boot);
  t.after(async () => { await m.close(); cleanup(); });
  return { dir, m };
}
function pathFor(dir: string, id: number) {
  const db = new DatabaseSync(join(dir, "catalog.sqlite"), { readOnly: true });
  try { return join(dir, String(db.prepare("SELECT key FROM records WHERE number=?").get(id)!.key), "world.sqlite"); }
  finally { db.close(); }
}
const move = { id: "one", type: "move.go", payload: { destination: "图书馆" } };
const location = (game: Awaited<ReturnType<typeof boot>>) => game.service<LocationV1>(LOCATION_V1)!.current();

test("save manager: immutable snapshots, repeated forks, receipts, resume and restart", async t => {
  const { m, dir } = fixture(t);
  const original = await m.newGame("第一局");
  const before = await m.save("上课前");
  const bytes = readFileSync(pathFor(dir, before.number));
  const receipt = await m.use(g => g.execute(move));
  const visited = await m.save("图书馆");
  assert.equal(visited.initialRevision, receipt.revision);
  const fork = await m.load(before.number, "另一条路");
  assert.equal(fork.parent, before.number);
  assert.equal(before.parent, original.number);
  assert.equal(fork.saveId, original.saveId);
  assert.notEqual(fork.branchId, original.branchId);
  assert.equal(await m.use(location), "教室");
  assert.deepEqual(await m.use(g => g.history()), []);
  const again = await m.load(before.number);
  assert.notEqual(again.branchId, fork.branchId);
  assert.deepEqual(readFileSync(pathFor(dir, before.number)), bytes);
  await m.load(visited.number);
  assert.deepEqual(await m.use(g => g.execute(move)), receipt);
  assert.equal(await m.use(g => g.history().length), 1);
  await m.resume(original.number);
  assert.equal(await m.use(location), "图书馆");
  const second = await m.newGame("第二局");
  assert.notEqual(second.saveId, original.saveId);
  await m.resume(fork.number);
  const rows = m.list();
  await m.close();
  const reopened = createSaveManager(dir, campus, boot);
  try {
    assert.deepEqual(reopened.list(), rows);
    assert.deepEqual(await reopened.resume(), fork);
    assert.equal(await reopened.use(location), "教室");
    await reopened.resume(original.number);
    assert.equal(await reopened.use(location), "图书馆");
  } finally { await reopened.close(); }
});

test("save manager: busy operations and second manager rejected, old host no longer writes", async t => {
  const { m, dir } = fixture(t);
  assert.throws(() => createSaveManager(dir, campus, boot), /save_library_busy/);
  await assert.rejects(m.save("A"), /save_session_required/);
  await m.newGame("A");
  const point = await m.save("现在");
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const running = m.use(async game => { await waiting; return game; });
  await assert.rejects(m.load(point.number), /save_manager_busy/);
  await assert.rejects(m.save("B"), /save_manager_busy/);
  await assert.rejects(m.close(), /save_manager_busy/);
  release();
  const old = await running;
  await m.load(point.number);
  assert.throws(() => old.execute(move), /kernel_unavailable|host_closed/);
  assert.equal(await m.use(location), "教室");
  await m.close();
  await assert.rejects(m.resume(), /save_manager_closed/);
});

test("save manager: damaged or missing files never initialize blank worlds or replace the current session", async t => {
  const { m, dir } = fixture(t);
  const original = await m.newGame("A");
  const snapshot = await m.save("存档");
  const file = pathFor(dir, snapshot.number);
  const before = m.list();
  writeFileSync(file + "-wal", "orphan");
  await assert.rejects(m.load(snapshot.number), /save_snapshot_journal/);
  rmSync(file + "-wal");
  writeFileSync(file, "broken");
  await assert.rejects(m.load(snapshot.number), /save_snapshot_changed/);
  await assert.rejects(m.load(original.number), /save_not_found/);
  await assert.rejects(m.resume(snapshot.number), /save_not_found/);
  await assert.rejects(m.save(" "), /save_label_invalid/);
  assert.deepEqual(m.list(), before);
  assert.equal(m.current()?.number, original.number);
  assert.equal(await m.use(location), "教室");
  const second = await m.newGame("B");
  const missing = pathFor(dir, original.number);
  rmSync(missing);
  await assert.rejects(m.resume(original.number), /save_file_unavailable/);
  assert.equal(m.last(), second.number);
  assert.throws(() => readFileSync(missing), /ENOENT/);
});

test("save manager: incompatible composition refused before boot, orphan directories ignored", async t => {
  const { m, dir } = fixture(t);
  const branch = await m.newGame("A");
  const cp = await m.save("档");
  await m.close();
  mkdirSync(join(dir, "interrupted"));
  const path = pathFor(dir, branch.number), original = readFileSync(path);
  const other = createSaveManager(dir, village, boot);
  try {
    assert.equal(other.list().length, 2);
    await assert.rejects(other.resume(), /composition_incompatible/);
    await assert.rejects(other.load(cp.number), /composition_incompatible/);
    assert.deepEqual(readFileSync(path), original);
    assert.equal(other.current(), undefined);
  } finally { await other.close(); }
});

test("save manager: failure during mount or catalog publication leaves prior game usable", async () => {
  const { dir, cleanup } = folder();
  let fail = false;
  const m = createSaveManager(dir, campus, async (profile: WorldProfile, path: string) => {
    if (fail) throw Error("fixture_mount_failed");
    return boot(profile, path);
  });
  try {
    const original = await m.newGame("A"), cp = await m.save("before");
    await m.use(g => g.execute(move));
    const before = readdirSync(dir).sort();
    fail = true;
    await assert.rejects(m.load(cp.number), /fixture_mount_failed/);
    fail = false;
    const db = new DatabaseSync(join(dir, "catalog.sqlite"));
    try { db.exec("CREATE TRIGGER fail BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT,'fixture_full'); END"); }
    finally { db.close(); }
    await assert.rejects(m.load(cp.number), /fixture_full/);
    await assert.rejects(m.save("失败"), /fixture_full/);
    assert.deepEqual(readdirSync(dir).sort(), before);
    assert.equal(m.list().length, 2);
    assert.equal(m.last(), original.number);
    assert.equal(await m.use(location), "图书馆");
  } finally { await m.close(); cleanup(); }
});

test("save manager CLI: saves and loads across processes, old default stays separate", () => {
  const { dir, cleanup } = folder();
  const cli = resolve("src/cli.ts");
  function play(commands: string[], managed = true) {
    const result = spawnSync(process.execPath, [cli, "campus", ...(managed ? ["--saves"] : [])], {
      cwd: dir, input: commands.join("\n") + "\n", encoding: "utf8", timeout: 20000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  try {
    const output = play(["save 放学前", "move 图书馆", "load 1", "load 2", "saves", "quit"]);
    assert.match(output, /已保存 #2 放学前/);
    assert.match(output, /编号或类型不对/);
    assert.match(output, /当前进度 #3 放学前/);
    assert.match(output, /#3 进度 放学前 · 来自 #2/);
    assert.match(play(["look", "quit"]), /教室/);
    assert.match(play(["resume 1", "look", "quit"]), /图书馆/);
    assert.match(play(["look", "quit"], false), /教室/);
  } finally { cleanup(); }
});

test("save manager: abrupt exit releases the lock and preserves committed progress and checkpoint", async () => {
  const { dir, cleanup } = folder();
  try {
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { createSaveManager } from "./src/adapters/save-manager.ts";
      import { boot } from "./src/host/boot.ts";
      import { campus } from "./src/worlds/profiles.ts";
      const m = createSaveManager(process.argv[1], campus, boot);
      await m.newGame("A");
      await m.save("before");
      await m.use(g => g.execute(${JSON.stringify(move)}));
      process.exit(31);
    `, dir], { encoding: "utf8", timeout: 20000 });
    if (child.error) throw child.error;
    assert.equal(child.status, 31, child.stderr);
    const reopened = createSaveManager(dir, campus, boot);
    try {
      await reopened.resume();
      assert.equal(await reopened.use(location), "图书馆");
      await reopened.load(2);
      assert.equal(await reopened.use(location), "教室");
    } finally { await reopened.close(); }
  } finally { cleanup(); }
});

test("save manager: a damaged event payload blocks resume even in a structurally valid database", async t => {
  const { m, dir } = fixture(t);
  const original = await m.newGame("A");
  await m.use(g => g.execute(move));
  const current = await m.newGame("B");
  const db = new DatabaseSync(pathFor(dir, original.number));
  try { db.exec("UPDATE events SET payload='{'"); } finally { db.close(); }
  await assert.rejects(m.resume(original.number), /save_json_invalid/);
  assert.equal(m.current()?.number, current.number);
  assert.equal(m.last(), current.number);
});
