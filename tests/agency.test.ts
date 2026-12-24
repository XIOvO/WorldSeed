import test from "node:test";
import assert from "node:assert/strict";
import { explicitDestination, reviewNarrative, doorIntent } from "../src/web/narrative.ts";
import { speakers } from "../src/web/scene-tools.ts";
import { openingArc } from "../src/worlds/oregairu-club.ts";

const scene={location:"教室",exits:["走廊","门厅"],actors:["甲","乙"],clock:null};
test("local actions and thoughts cannot authorize a change of room",async()=>{
  for(const input of ["我走到窗边","我走向老师","我心想：走进走廊","我没有走进走廊","明天去门厅"]){
    const result=await reviewNarrative(input,scene,async()=>({destination:"走廊",action:"走进走廊"}));
    assert.equal(result.destination,"",input);
    assert.equal(explicitDestination(input,scene.exits),"",input);
    assert.equal(result.action,"",input);
  }
  assert.equal(explicitDestination("我走进走廊。",scene.exits),"走廊");
  assert.equal(doorIntent("我明天敲门进入办公室"),false);
});
test("quoted movement stays speech, imagined speech stays private",async()=>{
  const plan=async()=>({speech:"我走进走廊",action:"我走进走廊",destination:"走廊"});
  for(const prefix of ["我说","我心想","他说"]){
    const r=await reviewNarrative(prefix+"：“我走进走廊”",scene,plan);
    assert.equal(r.speech,prefix==="我说"?"我走进走廊":"");
    assert.equal(r.action,"");
    assert.equal(r.destination,"");
  }
});
test("no arbitrary listener or implicit membership",()=>{
  assert.deepEqual(speakers(scene.actors,"你好",["丙"]),[]);
  assert.ok(openingArc.declined?.("我不加入社团，我只去看看。"));
  assert.ok(!openingArc.declined?.("我不加入会怎样？"));
  assert.ok(!openingArc.invitation?.("不用去部室了。"));
  assert.ok(openingArc.invitation?.("一起去部室吧。"));
});
