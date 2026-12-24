import assert from "node:assert/strict";
import {test,type TestContext} from "node:test";
import {cpSync,mkdtempSync,rmSync,writeFileSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {validate,schema} from "../src/worlds/wsp/format.ts";
import {readPackage,install,list,load} from "../src/worlds/wsp/store.ts";
import {simulate} from "../src/worlds/wsp/demo.ts";

function setup(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),"worldseed-wsp-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,"pack"),db=join(root,"packages.sqlite");
  cpSync("examples/wsp",dir,{recursive:true});
  return {dir,db};
}
test("WSP author schema and template match the loader",()=>{
  assert.deepEqual(schema(),JSON.parse(readFileSync("schemas/wsp/records.json","utf8")));
  assert.equal(readPackage("templates/wsp").hooks.length,0);
});
test("WSP version pin, atomic failure, repeat import, integrity",t=>{
  const {dir,db}=setup(t);
  const {id,version}=install(dir,db);
  assert.equal(install(dir,db).installed,false);
  const manifest=readPackage(dir).manifest[0];
  const write=()=>writeFileSync(join(dir,"manifest.json"),JSON.stringify(manifest));
  manifest.title="updated";write();
  assert.throws(()=>install(dir,db),/conflict/);
  manifest.version="1.1.0";write();
  assert.equal(install(dir,db).installed,true);
  assert.equal(list(db).length,2);
  assert.notEqual(load(db,id,version).manifest[0].title,"updated");
  writeFileSync(join(dir,"run.js"),"throw Error()");
  assert.throws(()=>install(dir,db),/unsupported file/);
  const conn=new DatabaseSync(db);
  try{conn.exec("UPDATE wsp_records SET body='{}' WHERE kind='hooks'");}finally{conn.close();}
  assert.throws(()=>load(db,id,version),/invalid/);
});
test("WSP rejects malformed references, cycles, unknown keys and bad times",()=>{
  const p=readPackage("examples/wsp");
  for(const patch of [{requires:["missing"]},{excludes:["signup"]},{after:["online"]},{opens:"2025-02-30T09:00:00"},
    {closes:"2023-08-01T10:00:00"},{eval:"x"},{origin:"canon"},{participants:[]}]){
    const copy=structuredClone(p);
    Object.assign(copy.hooks[0],patch);
    assert.throws(()=>validate(copy));
  }
  p.flags.push(p.flags[0]);assert.throws(()=>validate(p),/duplicate/);
});
for(const mode of ["paper","online","expire","decline"] as const){
  test("WSP SQLite → Flag → GM → unified Story over four days: "+mode,async t=>{
    const {dir,db}=setup(t);
    const meta=install(dir,db);
    const run=await simulate(load(db,meta.id,meta.version),mode);
    assert.equal(run.earlyCalls,0);
    assert.equal(run.calls,1);
    assert.equal(run.received,mode==="decline"?0:1);
    assert.equal(run.status.triggeredAt,"2025-04-08T09:15:00");
    assert.equal(run.status.phase,mode==="decline"?"invalidated":mode==="expire"?"expired":"resolved");
    assert.equal(run.status.outcome?.key,({paper:"paper-form-completed",online:"online-form-adopted",decline:"request-withdrawn",expire:"deadline-expired"})[mode]);
    assert.equal(run.completed,Number(mode==="online"||mode==="paper"));
    assert.equal(run.flags.submitted,run.completed===1);
  });
}
test("WSP disabled hook does not reach GM and unsupported rules fail closed",async ()=>{
  const p=readPackage("examples/wsp");
  p.flags.find(f=>f.id==="cancelled")!.initial=true;
  assert.equal((await simulate(p,"expire")).calls,0);
  p.hooks[0].delivery="message";
  await assert.rejects(simulate(p),/unsupported/);
});
