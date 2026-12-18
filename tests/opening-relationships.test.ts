import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { boot } from "../src/host/boot.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { createOpeningSession } from "../src/adapters/opening.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { withWorldOpening } from "../src/worlds/opening-world.ts";
import { activityClock } from "../src/plugins/world-clock/index.ts";
import { worldOpeningWithRelationships } from "../src/plugins/opening/index.ts";
import { OPENING_GRANTS_V1, type OpeningGrantsV1 } from "../src/sdk/services/character-activation.ts";
import { OPENING_CONTEXT_V1 } from "../src/sdk/services/opening.ts";
import { COGNITION_CHECK_V4, type EventCognitionCheck } from "../src/sdk/services/event-consumers.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import { demoPhone } from "../src/phone-demo.ts";

const roles = [
  ["同桌","relationship","old-friend","青梅竹马"],
  ["班长","next-door","neighbor","邻居"],
  ["管理员","family","relative","亲戚"],
];
const config = () => ({
  title:"开局",fields:[{id:"name",label:"姓名",kind:"text",maxLength:24}],
  actors:roles.map(r=>r[0]), starts:[{when:{},location:"教室",grants:[{actor:"班长",text:"值日",fields:[] as string[]}]}],
  relationships:roles.map(([actor,id,key,label])=>({actor,id,label:"与"+actor+"的关系",options:[
    {id:"none",label:"不认识",fact:"开局前没有见过玩家。",fields:[] as string[]},
    {id:key,label,fact:"开局前玩家是我的"+label+"。",fields:["name"]},
  ]})),
});
const base = {...agentCampus,plugins:[{module:activityClock,config:{date:"2025-04-08",secondOfDay:28800}},...agentCampus.plugins]};
const input = (mask:number)=>({name:"新生甲",...Object.fromEntries(roles.map(([,id,key],i)=>[id,mask&(1<<i)?key:"none"]))});

test("all eight independent ties expose only the chosen first-person grant and allowed fields",async()=>{
  const profile = withWorldOpening(base,config());
  for (let mask=0;mask<8;mask++) {
    const host = await boot(profile);
    try {
      const start = createOpeningSession(host)!;
      const grants = host.service<OpeningGrantsV1>(OPENING_GRANTS_V1)!;
      const source = host.service<ContextSourceV1>(OPENING_CONTEXT_V1)!;
      assert.doesNotMatch(JSON.stringify(start.form()),/开局前|值日/);
      assert.deepEqual(start.preview(input(mask)).answers,input(mask));
      assert.deepEqual(host.history(),[]);
      for (const [actor] of roles) assert.deepEqual(grants.read(actor),[]);
      start.confirm(input(mask));
      assert.deepEqual(source.read({scope:"public"}),[]);
      for (const [i,[actor,,,label]] of roles.entries()) {
        const known = !!(mask & (1<<i));
        const rows = grants.read(actor);
        assert.equal(rows[0].fact,known ? "开局前玩家是我的"+label+"。" : "开局前没有见过玩家。");
        assert.deepEqual(rows[0].fields,known?[{field:"姓名",value:"新生甲"}]:[]);
        assert.equal(rows.length,actor==="班长"?2:1);
        const query = {scope:"actor" as const,actorId:actor,playerText:"你好",location:"教室",visibleCharacterIds:roles.map(r=>r[0])};
        const text = JSON.stringify(source.read(query));
        for (const [peer,,,term] of roles) assert.equal(text.includes(term),actor===peer&&known);
        assert.equal(text.includes("新生甲"),known);
        assert.deepEqual(source.read({...query,visibleCharacterIds:[]}),[]);
      }
      assert.deepEqual(grants.read("路人"),[]);
    } finally {await host.close();}
  }
});

test("invalid grants and cross-actor field references fail closed, bad answers cannot confirm", async()=>{
  const invalid = async (change:(v:ReturnType<typeof config>)=>void)=>{
    const data=config();
    change(data);
    await assert.rejects(boot(withWorldOpening(base,data)),/opening_config_invalid/);
  };
  await invalid(v=>v.relationships[0].options[1].fields.push("family"));
  await invalid(v=>v.starts[0].grants[0].fields.push("relationship"));
  await invalid(v=>v.relationships[1].actor="同桌");
  await invalid(v=>v.relationships[1].actor="陌生角色");
  await invalid(v=>v.relationships[1].options[0].id="neighbor");
  await invalid(v=>v.relationships[1].id="name");
  const host=await boot(withWorldOpening(base,config()));
  try {
    const opening=createOpeningSession(host)!;
    assert.throws(()=>opening.confirm({...input(7),family:"old-friend"}),/opening_answers_invalid/);
    assert.throws(()=>opening.confirm({name:"玩家甲"}),/opening_answers_invalid/);
    assert.deepEqual(host.history(),[]);
  } finally {await host.close();}
});

test("first activation keeps the player relationship across reload and does not auto-add phone contacts",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"relationship-"));
  const path=join(dir,"play.sqlite");
  const prompts:string[]=[];
  const campus=demoPhone((_,prompt)=>prompts.push(prompt));
  const profile={...campus,plugins:campus.plugins.map(p=>p.module.id!=="world-opening"?p:
    {module:worldOpeningWithRelationships,config:config()})};
  let g=await openPlayerWorld(profile,path);
  const view = ()=>g.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!.read("同桌").find(e=>e.id==="social-player");
  try {
    await g.opening!.confirm(input(7));
    assert.deepEqual(g.phone!.contacts(),[]);
    await g.speak("你好",["同桌"]);
    assert.match(view()!.text,/青梅竹马/);
    assert.match(prompts[0],/新生甲/);
    assert.doesNotMatch(prompts[0],/邻居|亲戚|值日/);
    await g.close();
    g=await openPlayerWorld(profile,path);
    assert.deepEqual(g.opening!.current()!.answers,input(7));
    await g.opening!.confirm(input(7));
    await assert.rejects(g.opening!.confirm(input(0)));
    assert.match(view()!.text,/青梅竹马/);
    assert.equal(g.host.history().filter(e=>e.type==="opening.confirmed").length,1);
    assert.equal(g.host.history().filter(e=>e.type==="cognition.initialized").length,1);
    assert.deepEqual(g.phone!.contacts(),[]);
  } finally {await g.close();rmSync(dir,{recursive:true,force:true});}
});
