import { DAILY_MEMORY_V3 } from "../src/sdk/services/event-consumers.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { install, load } from "../src/worlds/wsp/store.ts";
import { openSession } from "../src/worlds/wsp/session.ts";

const dir = mkdtempSync(join(tmpdir(), "r7-session-"));
const db = join(dir, "library.sqlite"),
  file = join(dir, "game.sqlite");
let session;
try {
  const { id, version } = install("examples/wsp-runtime", db);
  const open = () => openSession(load(db, id, version), "morning", file);
  session = await open();
  async function action(text) {
    const result = await session.game.interpret(text);
    assert.equal(result.kind, "confirmation");
    await session.game.confirm(result.preview.id);
  }
  await session.game.opening.confirm({ name: "冬" });
  await action("我想去社团室");
  await session.game.explicit({ id: "time.continue", args: {} });
  await action("等5分钟");
  await action("我选剪纸");
  await session.game.phone.addContact("小羽");
  await session.game.phone.send(1, "暗号是紫藤花", "msg1");
  let durations = [];
  for (let day = 1; day <= 180; day++) {
    const g = session.game;
    const start = performance.now();
    if (day === 2) {
      await g.speak("昨天的暗号是什么", ["小羽"]);
      assert.match(
        JSON.stringify(session.snapshot("小羽").calls[0].recall),
        /紫藤花/,
      );
      await g.speak("昨天的暗号是什么", ["小林"]);
      assert.doesNotMatch(session.snapshot("小林").calls[0].input, /紫藤花/);
      await action("我选择展示剪纸");
    }
    await g.speak("今天是第" + day + "天，展演需要什么材料", ["小羽"]);
    const m = await g.explicit({ id: "time.wait", args: { seconds: "86400" } });
    assert.deepEqual(m.maintenance.memory.failures, []);
    durations.push(performance.now() - start);
    if ([1, 2, 7, 30, 60, 90, 120, 150, 180].includes(day)) {
      const snap = session.snapshot("小羽");
      assert.equal(snap.clock.day, day + 1);
      assert.deepEqual(snap.issues, []);
      assert.doesNotMatch(
        JSON.stringify(session.snapshot("小林").profile),
        /紫藤花/,
      );
      if (day >= 2)
        assert.equal(
          snap.wsp.hooks.find((h) => h.id === "show").phase,
          "resolved",
        );
      const memory = g.host.service(DAILY_MEMORY_V3).read("小羽");
      assert.equal(memory.length, day);
      assert.match(JSON.stringify(memory[0]), /紫藤花/);
      const events = g.host.latestSequence();
      await g.close();
      session = undefined;
      const bytes = statSync(file).size;
      session = await open();
      const next = session.snapshot("小羽");
      assert.equal(session.game.host.latestSequence(), events);
      assert.deepEqual(
        session.game.host.service(DAILY_MEMORY_V3).read("小羽"),
        memory,
      );
      assert.deepEqual(next.profile, snap.profile);
      assert.deepEqual(next.wsp, snap.wsp);
      assert.equal(session.game.phone.history(1).length, 2);
      durations.sort((a, b) => a - b);
      console.log({
        day,
        events,
        bytes,
        l1: memory.length,
        medianMs: Math.round(durations[Math.floor(durations.length / 2)]),
      });
      durations = [];
    }
  }
} finally {
  await session?.game.close();
  rmSync(dir, { recursive: true, force: true });
}
