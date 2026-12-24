import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {cpSync,mkdtempSync,rmSync,appendFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {createHash} from "node:crypto";
import {install,load,readPackage,describe} from "../src/worlds/wsp/store.ts";
import {openSession} from "../src/worlds/wsp/session.ts";
import {searchKnowledge} from "../src/worlds/wsp/knowledge.ts";
import {createCampaign,resumeCampaign} from "../src/worlds/wsp/campaign.ts";
import {openingDraft} from "../src/adapters/opening-draft.ts";

function setup(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"wsp-cif-")),pack=join(dir,"pack"),db=join(dir,"packs.sqlite");
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  cpSync("examples/wsp-runtime",pack,{recursive:true});
  cpSync("examples/cif-library",pack,{recursive:true});
  appendFileSync(join(pack,"characters/templates/examples.jsonl"),'\n'+JSON.stringify({id:"late",origin:"design",refs:[],
    availableFrom:"2026-05-03T00:00:00",role:"社团负责人",section:"motivation",text:"未到期的示例"}));
  install(pack,db);
  return {pack,db,dir,read:()=>load(db,"lantern","1.0.0")};
}
const light={id:"yu",level:"light",role:"社团负责人"} as const;
async function mock(_:string,input:string){
  return JSON.stringify(JSON.parse(input).missing.map(({section}:{section:string})=>({section,text:"沉吟片刻"+section})));
}
test("CIF templates: separate retrieval, fill once, persist, upgrade and isolate prompts",async t=>{
  const {read,dir}=setup(t),pack=read(),file=join(dir,"game.sqlite");
  assert.doesNotMatch(JSON.stringify(searchKnowledge(pack,"morning","先定时间")),/先看场地/);
  const a=await openSession(pack,"morning",file);
  try{
    const g=a.game;
    await g.opening!.confirm({name:"冬"});
    const result=await a.cif!.generate(light,async(s,input)=>{
      assert.match(input,/先看场地/);
      assert.match(input,/重视亲手/);
      assert.doesNotMatch(input,/未来档案|未到期|茶柜|参与者有机会/);
      return mock(s,input);
    });
    assert.equal(result.generated,true);
    assert.equal((await a.cif!.generate(light,async()=>assert.fail())).generated,false);
    const r=await g.interpret("我想去社团室");
    assert.equal(r.kind,"confirmation");
    await g.confirm(r.preview.id);
    await g.explicit({id:"time.continue",args:{}});
    for(const name of ["小羽","小林"]){
      await g.speak("下午好吗",[name]);
      const prompt=a.snapshot(name).calls[0].input;
      assert.equal(prompt.includes("沉吟片刻"),name==="小羽");
      assert.doesNotMatch(prompt,/先看场地/);
    }
  }finally{await a.game.close();}
  const b=await openSession(read(),"morning",file);
  try{
    assert.equal(b.cif!.read("yu")?.entries.length,3);
    for(const level of ["standard","full"] as const){
      const result=await b.cif!.generate({...light,level},async(s,input)=>{
        assert.match(input,/沉吟片刻/);
        assert.ok(!JSON.parse(input).missing.some((e:{section:string})=>["expression","values"].includes(e.section)));
        return mock(s,input);
      });
      assert.equal(result.entries.length,level==="full"?18:8);
    }
  }finally{await b.game.close();}
});
test("CIF generation: reject malformed candidates and stale async replies without writing",async t=>{
  const {read}=setup(t),a=await openSession(read(),"morning");
  try{
    const g=a.game,cif=a.cif!;
    await g.opening!.confirm({name:"冬"});
    for(const bad of [[],{flags:true},"not-json",[{section:"values",text:"改写"}]]){
      await assert.rejects(cif.generate(light,async()=>bad));
    }
    await assert.rejects(cif.generate(light,async(s,input)=>{
      await g.explicit({id:"time.wait",args:{seconds:"60"}});
      return mock(s,input);
    }));
    assert.equal(cif.read("yu"),undefined);
    await cif.generate(light,mock);
    assert.equal(cif.read("yu")?.entries.length,3);
  }finally{await a.game.close();}
});
test("CIF campaign: original NPC is save-local and does not change roster",async t=>{
  const {db,dir}=setup(t);
  const draft=await openingDraft(db,{world:"lantern",version:"1.0.0",text:"学生"});
  const id=await createCampaign(db,dir,draft,"冬");
  const open=()=>resumeCampaign(db,dir,id).open();
  const s=await open();
  try{
    await s.cif!.generate({id:"books",name:"小夏",role:"书店店员",level:"light"},async(system,input)=>{
      assert.match(input,/书架编号/);
      assert.doesNotMatch(input,/茶柜|旧道具/);
      return mock(system,input);
    });
    assert.ok(!s.roster.includes("小夏"));
  }finally{await s.game.close();}
  const resumed=await open();
  try{assert.equal(resumed.cif!.read("books")?.name,"小夏");}finally{await resumed.game.close();}
  const other=await resumeCampaign(db,dir,await createCampaign(db,dir,draft,"秋")).open();
  try{assert.equal(other.cif!.read("books"),undefined);}finally{await other.game.close();}
});
test("CIF: missing library preserves legacy digest and omits the plugin",async()=>{
  const pack=readPackage("examples/wsp-runtime");
  const {structure,tiers,examples,...legacy}=pack;
  assert.equal(describe(pack).digest,createHash("sha256").update(JSON.stringify(legacy)).digest("hex"));
  const s=await openSession(pack,"morning");
  try{assert.equal(s.cif,undefined);}finally{await s.game.close();}
});
import {offlineProfile} from "../src/worlds/wsp/offline.ts";
import {mountCif,cifSession} from "../src/worlds/wsp/cif.ts";
import {openPlayerWorld} from "../src/adapters/player-world.ts";
import {REFERENCE_SOURCE,ARCHIVE} from "../src/plugins/wsp-cif/index.ts";
import {validate} from "../src/worlds/wsp/format.ts";

test("CIF services can be cold replaced in an unchanged consumer",async t=>{
  const pack=setup(t).read(),start=pack.presets[0];
  const profile=mountCif(offlineProfile(pack,start.id),pack,start);
  const slot=profile.plugins.find(p=>p.module.id==="wsp-cif")!;
  slot.module={id:"alternate-cif",version:"1.1.0",inject:[],provides:[REFERENCE_SOURCE,ARCHIVE],apply(ctx){
    ctx.provide(REFERENCE_SOURCE,{read:()=>[]});
    ctx.provide(ARCHIVE,{read:(id:string)=>({id,name:"替代样板",level:"light",entries:[]})});
  }};
  const game=await openPlayerWorld(profile,":memory:");
  try{assert.equal(cifSession(game,pack,start)!.read("yu")!.name,"替代样板");}
  finally{await game.close();}
});
test("CIF validation rejects unresolved sections and non-additive tiers",t=>{
  const {pack}=setup(t);
  const file=join(pack,"characters/templates/examples.jsonl");
  appendFileSync(file,'\n'+JSON.stringify({id:"bad",role:"学生",origin:"design",refs:[],section:"missing",text:"示范"}));
  assert.throws(()=>readPackage(pack),/missing structure/);
  rmSync(file);
  const library=readPackage(pack);
  library.tiers.find(t=>t.id==="standard")!.sections=["values"];
  assert.throws(()=>validate(library),/invalid CIF tier/);
});
