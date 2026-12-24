import { createRequire } from "node:module";

// Local structural type keeps typechecking available on machines without optional native packages.
type Native = {
  add(id: bigint, vector: Float32Array, threads: number): void;
  search(query: Float32Array, count: number, threads: number): {keys: BigUint64Array; distances:Float32Array};
};
type Constructor = new(options: Record<string, number|string>) => Native;

export function loadUSearch(required: boolean): Constructor | undefined {
  try {
    const {Index} = createRequire(import.meta.url)("usearch");
    if (typeof Index === "function") return Index;
  } catch { /* no supported binary */ }
  if (required) throw Error("usearch_unavailable");
}

/** Only process-local ordinal keys. The caller supplies one authorized snapshot at a time. */
export function buildUSearch(Index: Constructor, pool: Map<string, Float32Array>, width: number) {
  const ids = Array.from(pool.keys()).sort();
  const index = new Index({dimensions:width, metric:"cos", quantization:"f32", expansion_search:320});
  ids.forEach((id,i) => index.add(BigInt(i),pool.get(id)!,1));
  return {
    pool,
    candidates(query: Float32Array) {
      const count = Math.min(ids.length, 120);
      const {keys,distances} = index.search(query,count,1);
      // A cluster of identical vectors can hide the only relevant seed outside the ANN window.
      if (count < ids.length && distances.every(d=>d===distances[0])) return pool;
      if (keys.length !== count || new Set(keys).size !== count) throw Error("usearch_result_invalid");
      return Array.from(keys, k => {
        const id = ids[Number(k)];
        if (id === undefined) throw Error("usearch_key_invalid");
        return [id,pool.get(id)!] as const;
      });
    },
  };
}
