// Optional replay on local synthetic data. Never contacts an encoder or reads game saves.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actor, scenario, refresh } from "../fixtures/recall-campus.ts";
import { RECALL_CONTEXT_V1 } from "../../src/sdk/services/recall.ts";
import { VECTOR_RECALL_V1, type VectorRecallV1 } from "../../src/sdk/services/vector-recall.ts";
import type { ContextSourceV1 } from "../../src/sdk/services/context.ts";

const folder = process.argv[2];
if (!folder) throw Error("Expected path to WorldSeed-Recall-Lab");
const raw = readFileSync(join(folder, "cases.json"));
const cases: { docs: Record<string, string>; previous: Record<string, string>; ambiguous: string[];
  explicit: Record<string, string[]>; unrelated: string[] } = JSON.parse(raw.toString("utf8"));
const data: { model: string; revision: string; sha256: string; vectors: Record<string, number[]> } =
  JSON.parse(readFileSync(join(folder, "vectors.json"), "utf8"));
assert.equal(createHash("sha256").update(raw).digest("hex"), data.sha256);
const byText = new Map(Object.entries(cases.docs).map(([id, text]) => [text, id]));
const encoded: string[] = [];
const root = mkdtempSync(join(tmpdir(), "query-replay-"));
const { open, start, play, prompt } = scenario(root, text => {
  encoded.push(text);
  const v = data.vectors[text];
  assert.equal(v?.length, 384, text);
  return v;
});
const m = open();
const modes = ["current", "always", "conditional", "conditional+topic"];
const totals = modes.map(mode => ({ mode, followTop1: 0, followTop2: 0, changedTop1: 0, changedTop2: 0, unsupportedAny: 0, expanded: 0 }));
const n = { follow: 0, changed: 0, unsupported: 0 };
try {
  await m.newGame("语义对照");
  await m.use(start);
  await m.use(g => play(g, Object.values(cases.docs)));
  assert.equal(await m.use(refresh), Object.keys(cases.docs).length);
  await m.use(async g => {
    const history = g.host.history();
    const source = g.host.service<ContextSourceV1>(RECALL_CONTEXT_V1)!;
    const vector = g.host.service<VectorRecallV1>(VECTOR_RECALL_V1)!;
    const cache = new Map<string, string[]>();
    async function retrieve(text: string) {
      const cached = cache.get(text);
      if (cached) return cached;
      assert.equal(data.vectors[text]?.length, 384, text);
      const before = encoded.length;
      const hits = await vector.withQuery(actor, text, () => source.read({
        scope: "actor", actorId: actor, playerText: text, visibleCharacterIds: [actor, "管理员"], location: "图书馆",
      }).map(row => JSON.parse(row.text)).filter(hit => hit.memoryKind === "entry").map(hit => hit.content as string));
      // No consolidated entries exist for today. The index skips encoding on an empty date.
      assert.deepEqual(encoded.slice(before), text.includes("今天") ? [] : [text]);
      assert.ok(hits.every(h => byText.has(h)));
      cache.set(text, hits);
      return hits;
    }

    for (const [id, prev] of Object.entries(cases.previous)) {
      const topic = /^刚才我们在说(.+?)。$/u.exec(prev)?.[1];
      async function check(group: keyof typeof n, q: string, expected?: string) {
        n[group]++;
        const rows: string[][] = [];
        // Deliberately small heuristic for this development set. No labels enter the rule.
        const follow = /^(?:昨天|上次|之前)?(?:那个|那件|的那个|拜托你)|^你还记得我们的/u.test(q);
        for (const score of totals) {
          const expand = score.mode === "always" || (score.mode !== "current" && follow);
          if (expand) score.expanded++;
          const hits = [...await retrieve(expand ? prev + " " + q : q)];
          // Stable reorder of existing authorized candidates only.
          if (score.mode === "conditional+topic" && expand && topic)
            hits.sort((a, b) => Number(b.includes(topic)) - Number(a.includes(topic)));
          const result = hits.map(text => byText.get(text)!);
          rows.push(result);
          if (group === "unsupported") score.unsupportedAny += Number(result.length > 0);
          else {
            score[group === "follow" ? "followTop1" : "changedTop1"] += Number(result[0] === expected);
            score[group === "follow" ? "followTop2" : "changedTop2"] += Number(result.slice(0, 2).includes(expected!));
          }
        }
        if (group === "follow") console.log(id, q, rows.map(row => row.join(",") || "-").join(" | "));
      }
      for (const q of cases.ambiguous) await check("follow", q, id);
      for (const [other, questions] of Object.entries(cases.explicit))
        if (other !== id) for (const q of questions) await check("changed", q, other);
      for (const q of cases.unrelated) await check("unsupported", q);
    }
    // Check production prompts separately from experimental pre-budget rankings.
    for (const q of [cases.explicit.club[0], cases.ambiguous[2], cases.unrelated[0]]) {
      const request = await prompt(g, q);
      assert.deepEqual(request.filter(r => r.memoryKind === "entry").map(r => r.content), await retrieve(q));
    }
    assert.deepEqual(g.host.history(), history);
  });
  console.log(data.model, data.revision, n);
  console.table(totals);
} finally { await m.close(); rmSync(root, { recursive: true, force: true }); }
