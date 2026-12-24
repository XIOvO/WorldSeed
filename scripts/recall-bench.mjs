import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { openVectorIndex } from "../src/adapters/vector-index.ts";
const dir = mkdtempSync(join(tmpdir(), "r7-vector-"));
const encoder = {
  space: { provider: "fixture", model: "test", revision: "1", dimensions: 32 },
  async embed(texts) {
    return texts.map((x) =>
      Array.from({ length: 32 }, (_, j) =>
        Math.sin((Number(x) + 1) * (j + 1) * 1.736 + j * j * 0.1),
      ),
    );
  },
};
const entries = Array.from({ length: 10000 }, (_, i) => ({
  id: "m" + i,
  content: String(i),
  day: 1,
  evidenceIds: [String(i)],
}));
const truth = [];
try {
  for (const backend of ["exact", "usearch"]) {
    const index = openVectorIndex({
      file: join(dir, "bench.vectors.sqlite"),
      saveId: "s",
      branchId: "main",
      minCosine: 0.1,
      backend,
    });
    try {
      let i = 0;
      for (const actorId of ["a", "a", "a", "b", "a", "b", "a", "a"]) {
        const text = String(37 + 997 * i);
        const start = performance.now();
        const { hits, encoded } = await index.prepare(
          {
            entries,
            actorId,
            text,
            current: () => true,
            signal: new AbortController().signal,
          },
          encoder,
        );
        const ms = Math.round(performance.now() - start);
        if (backend === "exact") truth.push(hits);
        const overlap = hits.filter((h) =>
          truth[i].some((b) => b.id === h.id),
        ).length;
        console.log(
          backend,
          actorId,
          ms,
          encoded,
          hits[0]?.id,
          overlap,
          truth[i].length,
        );
        assert.equal(hits[0].id, "m" + text);
        i++;
      }
    } finally {
      index.close();
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
