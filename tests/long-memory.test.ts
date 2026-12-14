import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { RECALL_CONTEXT_V1 } from "../src/sdk/services/recall.ts";
import { VECTOR_RECALL_V1, type VectorRecallV1 } from "../src/sdk/services/vector-recall.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import { actor, clock, diary, refresh, scenario, story, type Game } from "./fixtures/recall-campus.ts";

// Deterministic synthetic vectors exercise the store and query path, not semantic quality.
function encode(text: string) {
  const bytes = createHash("sha512").update(text).digest();
  return Array.from({ length: 384 }, (_, i) => (bytes[i >> 3] & (1 << (i % 8))) ? 1 : -1);
}
const early = "读书会约好用青柠作为电子表单的代号。";
const midpoint = "天文社约好了去山顶观察流星雨。";
const late = "班级相册的封面选了白桦林。";
const state = (g: Game) => ({ clock: clock(g), story: story(g), diary: diary(g), events: g.host.history() });
const size = (root: string, n: number) => {
  const db = new DatabaseSync(join(root, "catalog.sqlite"), { readOnly: true });
  try {
    const key = db.prepare("SELECT key FROM records WHERE number=?").get(n)!.key;
    return statSync(join(root, String(key), "world.sqlite")).size;
  } finally { db.close(); }
};
const elapsed = (start: number) => Math.round((performance.now() - start) * 10) / 10;

test("campus: 30 daily conversations, recall in actual requests, restart and isolated rewind", async t => {
  const root = mkdtempSync(join(tmpdir(), "worldseed-month-"));
  const { open, start, play, prompt } = scenario(root, encode);
  let manager = open();
  try {
    const original = await manager.newGame("校园");
    await manager.use(start);
    let checkpoint = 0, previous: ReturnType<typeof state> | undefined;
    for (let day = 1; day <= 30; day++) {
      const line = day === 1 ? early : day === 15 ? midpoint : day === 30 ? late :
        "图书馆值日时整理了第" + day + "号书架。";
      await manager.use(g => play(g, [line]));
      assert.equal(await manager.use(refresh), 1);
      if (![1, 7, 15, 30].includes(day)) continue;
      const saved = await manager.use(state);
      assert.equal(saved.diary.length, day);
      const begin = performance.now();
      const point = await manager.save("第" + day + "天后");
      const saveMs = elapsed(begin);
      if (day === 15) { checkpoint = point.number; previous = saved; }
      await manager.close();
      const restart = performance.now();
      manager = open();
      assert.equal((await manager.resume()).number, original.number);
      const resumeMs = elapsed(restart);
      assert.deepEqual(await manager.use(state), saved);
      assert.equal(await manager.use(refresh), 0);
      const samples: number[] = [], recallSamples: number[] = [];
      const text = "读书会的青柠代号是什么？";
      await manager.use(async g => {
        const recall = g.host.service<ContextSourceV1>(RECALL_CONTEXT_V1)!;
        const vector = g.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!;
        for (let i = 0; i < 11; i++) {
          const start = performance.now();
          const rows = await vector.withQuery(actor, text, () => recall.read({
            scope: "actor", actorId: actor, location: "图书馆", visibleCharacterIds: [actor, "管理员"], playerText: text,
          }));
          recallSamples.push(elapsed(start));
          assert.ok(rows.some(r => JSON.parse(r.text).content === early));
        }
      });
      for (let i = 0; i < 5; i++) {
        const query = performance.now();
        const hits = await manager.use(g => prompt(g, text));
        samples.push(elapsed(query));
        assert.ok(hits.some(h => h.memoryKind === "entry" && h.day === 1 && h.content === early));
      }
      assert.deepEqual(await manager.use(g => g.host.history()), saved.events);
      t.diagnostic(JSON.stringify({ day, events: saved.events.length, bytes: size(root, point.number),
        saveMs, resumeMs, medianRecallMs: recallSamples.sort((a, b) => a - b)[5], medianPromptMs: samples.sort((a, b) => a - b)[2] }));
    }
    const future = await manager.use(state);
    assert.equal(future.clock.day, 31);
    const check = async (q: string, who = actor) => manager.use(g => prompt(g, q, who));
    assert.ok((await check("天文社约好去哪里看流星雨？")).some(h => h.content === midpoint && h.day === 15));
    assert.ok((await check("昨天班级相册的封面选了什么？")).some(h => h.content === late));
    assert.ok(!(await check("昨天读书会的青柠代号是什么？")).some(h => h.content === early));
    assert.ok(!(await check("读书会的青柠代号是什么？", "管理员")).some(h => h.content === early));
    const beforeLoad = performance.now();
    const fork = await manager.load(checkpoint);
    t.diagnostic("day 15 load into new branch ms=" + elapsed(beforeLoad));
    assert.notEqual(fork.branchId, original.branchId);
    assert.deepEqual(await manager.use(state), previous);
    assert.equal(await manager.use(refresh), 15);
    assert.ok(!(await check("班级相册的封面选了什么？")).some(h => h.content === late));
    const changed = "班级相册的封面选了樱花树。";
    await manager.use(g => play(g, [changed]));
    assert.ok((await check("昨天班级相册的封面选了什么？")).some(h => h.content === changed));
    await manager.resume(original.number);
    assert.deepEqual(await manager.use(state), future);
    assert.ok(!(await check("班级相册的封面选了什么？")).some(h => h.content === changed));
  } finally {
    await manager.close();
    rmSync(root, { recursive: true, force: true });
  }
});
