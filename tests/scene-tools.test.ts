import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {companionFor,findRoute,sceneSource,speakers} from "../src/web/scene-tools.ts";
import {isNarrative,reviewNarrative,publicAction} from "../src/web/narrative.ts";

test("scene references are optional, exact and isolated",()=>{
  const dir=mkdtempSync(join(tmpdir(),"scene-"));
  const file=join(dir,"scene-slices.json");
  try{
    const row={worldId:"a",eventId:"visit",content:"sample"};
    writeFileSync(file,JSON.stringify([row]));
    assert.equal(sceneSource(dir,"a","visit",true)?.content,"sample");
    writeFileSync(file,JSON.stringify([row,{...row,order:2,content:"next"}]));
    assert.equal(sceneSource(dir,"a","visit",true,2)?.content,"next");
    assert.equal(sceneSource(dir,"a","visit",true,3),undefined);
    assert.equal(sceneSource(dir,"a","visit",false),undefined);
    assert.equal(sceneSource(dir,"b","visit",true),undefined);
    assert.equal(sceneSource(dir,"a","other",true),undefined);
    writeFileSync(file,JSON.stringify([row,row]));
    assert.equal(sceneSource(dir,"a","visit",true),undefined);
    writeFileSync(file,"{");
    assert.equal(sceneSource(dir,"a","visit",true),undefined);
  }finally{unlinkSync(file);rmdirSync(dir)}
});
test("automatic routing respects exits and rejects cycles",()=>{
  const g={A:["B"],B:["A","C"],C:[]};
  assert.deepEqual(findRoute(g,"A",["B"],"C"),["B","C"]);
  assert.deepEqual(findRoute(g,"A",[],"C"),[]);
  assert.deepEqual(findRoute(g,"A",["B"],"D"),[]);
});
test("speaker suggestions must be present",()=>{
  assert.deepEqual(speakers(["甲","乙"],"乙，你呢",["甲"]),["乙"]);
  assert.deepEqual(speakers(["甲","乙"],"你好",["丙"],"乙"),["乙"]);
});
test("silent turns do not expose thoughts or accept invented movement",async()=>{
  assert.ok(isNarrative("……"));
  assert.equal(publicAction("我点头，心想算了","算了"),"");
  const r=await reviewNarrative("我点了点头，心想算了",{actors:["甲"],clock:null,location:"A",exits:["B"]},
    async()=>({action:"我点了点头",thought:"算了",speech:"算了",destination:"B"}));
  assert.deepEqual([r.action,r.speech,r.destination],["我点了点头","",""]);
});

test("follow requires an identifiable present actor and a real departure",()=>{
  const cast=["小林","小羽"];
  assert.equal(companionFor("我跟着小林去了办公室",cast),"小林");
  assert.equal(companionFor("我跟了上去",cast),undefined);
  assert.equal(companionFor("我跟了上去",cast,"小羽"),"小羽");
  assert.equal(companionFor("我跟了上去",cast,"陌生人"),undefined);
  assert.equal(companionFor("如果跟着小林去",cast),undefined);
  assert.equal(companionFor("我不想跟着小羽走",cast),undefined);
});
