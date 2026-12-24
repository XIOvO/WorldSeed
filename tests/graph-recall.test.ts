import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {boot} from "../src/host/boot.ts";
import {withVectorRecall} from "../src/adapters/vector-world.ts";
import {graphExpansion} from "../src/adapters/graph-recall.ts";
import {memoryRetrieval} from "../src/plugins/memory-retrieval/index.ts";
import type {WorldProfile} from "../src/sdk/index.ts";
import {DAILY_MEMORY_V2} from "../src/sdk/services/daily-memory.ts";
import {DAY_CLOCK_V1} from "../src/sdk/services/day-clock.ts";
import {EMBEDDING_V1} from "../src/sdk/services/embedding.ts";
import {VECTOR_RECALL_V1,type VectorRecallV1} from "../src/sdk/services/vector-recall.ts";
import {LEXICAL_SOURCE_V1,PENDING_MEMORY_V1,RETRIEVAL_V1,type RecallDocument,type RetrievalV1} from "../src/sdk/services/recall.ts";

function installed(name:string) {
  try {return !!createRequire(import.meta.url)(name);} catch {return false;}
}
const skip=!installed("graphology") && "Graphology not installed";
const doc=(id:string,cue:string,evidence=id,day=1):RecallDocument=>({
  kind:"entry",id,content:id,importance:0.5,cues:[cue],day,evidenceIds:[evidence],
});
test("graph: bounded expansion, no cross-type collisions, common hubs or chained guesses",{skip},()=>{
  const expand=graphExpansion();
  const scores=new Map([["seed",1]]);
  const docs=[doc("seed","读书会","e1"),doc("peer","读书会","e2"),doc("same","其他","e1"),
    doc("wrong","其他","读书会"),doc("chain","其他","e2")];
  assert.deepEqual(expand(docs,scores).map(h=>[h.id,h.via]),[["same","e:e1"],["peer","c:读书会"]]);
  assert.deepEqual(expand(docs,new Map([["seed",0.3]])),[]);
  const hub=Array.from({length:10},(_,i)=>doc(String(i),"读书会"));
  assert.deepEqual(expand([docs[0],...hub],scores),[]);
  assert.deepEqual(expand([docs[0],...hub.slice(0,6)],scores).length,3);
  assert.deepEqual(expand(Array(4097).fill(docs[0]),scores),[]);
});

test("graph: vector seed retrieves distinct linked L1 only in eligible actor and day, no extra embeddings",{skip},async t=>{
  const root=mkdtempSync(join(tmpdir(),"ws-graph-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const first=[doc("seed","读书会"),...Array.from({length:540},(_,i)=>doc("other"+i,"普通消息"))];
  const read=(actor:string)=>actor==="a" ? [
    {actorId:actor,day:1,entries:first},{actorId:actor,day:2,entries:[doc("linked","读书会","e",2)]}
  ] : [{actorId:actor,day:1,entries:[doc("private","读书会")]}];
  const sources=[LEXICAL_SOURCE_V1];
  const profile:WorldProfile={id:"graph-test",plugins:[
    {module:{id:"fixture",version:"1",inject:[],provides:[DAILY_MEMORY_V2,DAY_CLOCK_V1,PENDING_MEMORY_V1,LEXICAL_SOURCE_V1],
      apply(ctx){
        ctx.provide(DAILY_MEMORY_V2,{actors:()=>["a","b"],read});
        ctx.provide(DAY_CLOCK_V1,{day:()=>3});
        ctx.provide(PENDING_MEMORY_V1,{read:()=>({day:3,evidence:[]})});
        ctx.provide(LEXICAL_SOURCE_V1,{rank:()=>[]});
      }},config:null},
    {module:memoryRetrieval(sources),config:{sources}},
    {module:{id:"consumer",version:"1",inject:[VECTOR_RECALL_V1],provides:[],apply(){}},config:null},
  ]};
  let encoded=0;
  for(const graph of [false,true]){
    const world=withVectorRecall(profile,{graph,backend:installed("usearch")?"usearch":"exact",
      file:join(root,"test.vectors.sqlite"),saveId:"s",branchId:"b",minCosine:0.8,allow:()=>true,
      embedding:{module:{id:"encoder",version:"1",inject:[],provides:[EMBEDDING_V1],apply(ctx){
        ctx.provide(EMBEDDING_V1,{space:{provider:"local",model:"fixture",revision:"1",dimensions:2},
          async embed(texts:string[]){encoded+=texts.length;return texts.map(s=>s==="seed"||s==="question"||/^第\d+天$/.test(s)?[1,0]:[0,1]);}});
      }},config:null}});
    const host=await boot(world);
    try {
      const vector=host.service<VectorRecallV1>(VECTOR_RECALL_V1)!;
      const recall=host.service<RetrievalV1>(RETRIEVAL_V1)!;
      const ask=(actorId:string,day?:number)=>{
        const text=day ? "第"+day+"天" : "question";
        return vector.withQuery(actorId,text,()=>recall.recall({
          actorId,day,text,location:"",visibleCharacterIds:[],
        }).map(h=>h.document.id));
      };
      const before=encoded;
      assert.deepEqual(await ask("a"),graph?["seed","linked"]:["seed"]);
      assert.equal(encoded-before,graph?1:543);
      assert.deepEqual(await ask("b"),[]);
      assert.deepEqual(await ask("a",1),["seed"]);
      assert.deepEqual(await ask("a",2),[]);
      assert.deepEqual(host.history(),[]);
    } finally {await host.close();}
  }
});
