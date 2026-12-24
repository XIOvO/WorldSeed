import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openVectorIndex} from "../src/adapters/vector-index.ts";
import {loadUSearch} from "../src/adapters/usearch.ts";
import type {EmbeddingV1} from "../src/sdk/services/embedding.ts";

test("USearch: native candidates, exact rescoring, snapshot replacement and isolation",{
  skip: !loadUSearch(false) && "optional native dependency absent"
}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),"ws-ann-"));
  const options={file:join(dir,"test.vectors.sqlite"),saveId:"a",branchId:"main",minCosine:0.1};
  const ann=openVectorIndex({...options,backend:"usearch"});
  const exact=openVectorIndex({...options,backend:"exact"});
  const auto=openVectorIndex({...options,backend:"auto"});
  t.after(()=>{ann.close();exact.close();auto.close();rmSync(dir,{recursive:true,force:true});});
  const encoder:EmbeddingV1={
    space:{provider:"fixture",model:"test",revision:"1",dimensions:32},
    async embed(texts){return texts.map(x=>Array.from({length:32},(_,j)=>Math.sin((Number(x)+1)*(j+1)*1.736+j*j*0.1)));}
  };
  const entries=Array.from({length:600},(_,i)=>({id:"m"+i,content:String(i),day:1,evidenceIds:[String(i)]}));
  const batch={entries,actorId:"a",text:"37",current:()=>true,signal:new AbortController().signal};
  const baseline=await exact.prepare(batch,encoder);
  const first=await ann.prepare(batch,encoder);
  assert.equal(first.encoded,0);
  assert.equal(first.hits[0].id,"m37");
  assert.ok(first.hits.filter(h=>baseline.hits.some(b=>b.id===h.id && b.relevance===h.relevance)).length>=38);
  assert.deepEqual(await ann.prepare(batch,encoder),first);
  assert.equal((await auto.prepare(batch,encoder)).hits[0].id,"m37");
  // Same query and vectors, disjoint identities. Returning to either scope must never leak IDs.
  const other = { ...batch, actorId: "alternate", entries: entries.map(e => ({ ...e, id: "alt-" + e.id })) };
  assert.equal((await ann.prepare(other, encoder)).hits[0].id, "alt-m37");
  assert.deepEqual(await ann.prepare(batch, encoder), first);
  const again = await ann.prepare(other, encoder);
  assert.equal(again.encoded, 0);
  assert.ok(again.hits.every(hit => hit.id.startsWith("alt-")));
  const restricted = { ...other, entries: other.entries.filter(e => e.id !== "alt-m37") };
  assert.ok(!(await ann.prepare(restricted, encoder)).hits.some(hit => hit.id === "alt-m37"));
  assert.deepEqual(await ann.prepare(batch, encoder), first);
  const narrower={...batch,entries:entries.filter(e=>e.id!=="m37")};
  assert.ok(!(await ann.prepare(narrower,encoder)).hits.some(h=>h.id==="m37"));
  assert.equal((await ann.prepare({...batch,actorId:"b"},encoder)).encoded,600);
  assert.equal((await ann.prepare(batch,encoder)).encoded,1);
  assert.equal((await exact.prepare({...batch,rebuild:true},encoder)).encoded,600);
  assert.equal((await ann.prepare(batch,encoder)).hits[0].id,"m37");
  assert.equal((await ann.prepare({...batch,entries:entries.slice(0,3),text:"1"},encoder)).hits[0].id,"m1");
});

test("vector backend rejects invalid configuration before opening a file",()=>{
  assert.throws(()=>openVectorIndex({file:"",saveId:"s",branchId:"b",minCosine:0,backend:"bad" as "auto"}),/vector_backend_invalid/);
});
