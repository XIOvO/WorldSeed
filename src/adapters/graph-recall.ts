import { journalCandidates } from "./debug-journal.ts";
import { createRequire } from "node:module";
import type { RecallDocument } from "../sdk/services/recall.ts";

// Keep optional dependencies outside plugin code. No graph state survives a query.
interface Graph {
  mergeEdge(a: string, b: string): unknown;
  neighbors(node: string): string[];
  hasNode(node: string): boolean;
}
type Link = { id:string; relevance:number; seed:string; via:string };
const order = (a:string,b:string) => a < b ? -1 : a > b ? 1 : 0;

export function graphExpansion() {
  const {UndirectedGraph} = createRequire(import.meta.url)("graphology") as {
    UndirectedGraph: new () => Graph;
  };
  return (docs:readonly RecallDocument[], scores:ReadonlyMap<string,number>):Link[] => {
    if (!scores.size || docs.length < 2 || docs.length > 4096) return [];
    const seeds = docs.filter(d=>d.kind==="entry" && (scores.get(d.id) ?? 0)>=0.4)
      .sort((a,b)=>scores.get(b.id)!-scores.get(a.id)! || order(a.id,b.id)).slice(0,4);
    if (!seeds.length) return [];
    // Limit high-degree hubs before building the graph. Evidence and cues never share a namespace.
    const wanted = new Map<string,Set<string>>();
    function visit(d:RecallDocument, seed:boolean) {
      function index(key:string) {
        let bucket=wanted.get(key);
        if (!bucket && seed) wanted.set(key,bucket=new Set());
        if (bucket && bucket.size<=8) bucket.add("m:"+d.id);
      }
      for (const id of d.evidenceIds) index("e:"+id);
      for (const value of d.cues) {
        const cue=value.trim().normalize("NFKC").toLowerCase();
        if (cue.length>=3) index("c:"+cue);
      }
    }
    for (const d of seeds) visit(d,true);
    for (const d of docs) if (d.kind==="entry") visit(d,false);
    const graph=new UndirectedGraph();
    for (const [key,ids] of wanted) {
      if (ids.size<2 || ids.size>8) continue;
      for (const id of ids) graph.mergeEdge(id,key);
    }
    const hits=new Map<string,Link>();
    for (const seed of seeds) {
      const start="m:"+seed.id;
      if (!graph.hasNode(start)) continue;
      for (const via of graph.neighbors(start)) {
        const relevance=scores.get(seed.id)!*(via.startsWith("e:") ? 0.55 : 0.35);
        for (const target of graph.neighbors(via)) {
          const id=target.slice(2);
          if ((scores.get(id) ?? 0)>=0.12 || (hits.get(id)?.relevance ?? 0)>=relevance) continue;
          hits.set(id,{id,relevance,seed:seed.id,via});
        }
      }
    }
    const selected = Array.from(hits.values()).sort((a,b)=>b.relevance-a.relevance || order(a.id,b.id)).slice(0,3);
    journalCandidates("graph",selected);
    return selected;
  };
}
