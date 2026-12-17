import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { demoCampus, demoPhone } from "../src/phone-demo.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import { DAILY_MEMORY_V3, type EventDailyMemory, EVIDENCE_QUOTES_V1, type EvidenceQuotesV1 } from "../src/sdk/services/event-consumers.ts";
import { PHONE_V1, PHONE_OPPORTUNITY, type PhoneV1 } from "../src/sdk/services/phone.ts";
import type { OpportunityProviderV1 } from "../src/sdk/services/gm.ts";
import type { PluginModule } from "../src/sdk/index.ts";

type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
async function start(game: Game) {
  await game.opening!.confirm({name:"甲",relationship:"new-student","private-note":"仅班长"});
  for (const id of ["同桌","班长","管理员"]) await game.phone!.addContact(id);
  return game.phone!;
}
const wait = (game: Game,seconds: number) => game.explicit({id:"time.wait",args:{seconds:String(seconds)}});

test("remote chat and group messages use scoped evidence, CIF and separate unread cursors", async () => {
  const prompts = new Map<string,string>();
  const game = await openPlayerWorld(demoPhone((actor,prompt)=>prompts.set(actor,prompt)));
  try {
    const p = await start(game);
    assert.equal(p.contacts().length,3);
    await p.group("读书会",["同桌","班长"]);
    const result = await p.send(3,"私人问题","retry");
    assert.equal(result.maintenance.gm?.completed,1);
    await p.send(3,"私人问题","retry");
    assert.equal(p.history(3).length,2);
    await assert.rejects(p.send(3,"不同内容","retry"),/command_id_conflict/);
    await p.send(4,"群内讨论");
    assert.deepEqual(p.history(4).map(m=>m.actor),[null,"同桌","班长"]);
    assert.match(prompts.get("同桌")!,/cif04.voice/);
    assert.match(prompts.get("同桌")!,/手机群聊/);
    assert.doesNotMatch(prompts.get("同桌")!,/私人问题|仅班长/);
    assert.doesNotMatch(prompts.get("班长")!,/私人问题/);
    assert.equal(p.inbox()[0].unread,2);
    await p.read(4);
    assert.equal(p.inbox().find(t=>t.id===4)!.unread,0);
    assert.equal(p.inbox().find(t=>t.id===3)!.unread,1);
    const events = game.host.service<EventEvidenceV2>(EVIDENCE_V2)!;
    const quotes = game.host.service<EvidenceQuotesV1>(EVIDENCE_QUOTES_V1)!;
    assert.equal(events.read("管理员").length,2);
    assert.equal(events.read("同桌").length,3);
    assert.deepEqual(quotes.playerStatements(events.read("同桌")[0],"同桌"),["群内讨论"]);
    assert.ok(!game.host.history().some(e=>e.type==="talk.spoke"));
    await game.speak("刚刚的讨论",["同桌"]);
    assert.match(prompts.get("同桌")!,/群内讨论/);
    assert.doesNotMatch(prompts.get("同桌")!,/私人问题/);
  } finally { await game.close(); }
});

test("deferred mail, calendar reminders and proactive GM sends survive reopen and midnight", async t => {
  const dir = mkdtempSync(join(tmpdir(),"ws-phone-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const open = () => openPlayerWorld(demoPhone(),join(dir,"save.sqlite"));
  let g = await open();
  try {
    let p = await start(g);
    await p.send(1,"稍后回复");
    assert.equal(p.history(1).length,1);
    await p.plan("2025-04-09","00:01","记得带书",p.history(1)[0].id);
    assert.equal(p.calendar("2025-04-09").activities[0].title,"读书会");
    assert.equal(p.calendar("2025-04-09").personal[0].messageId,1);
    await g.close();
    g = await open(); p = g.phone!;
    await wait(g,299);
    assert.equal(p.history(1).length,1);
    await wait(g,1);
    assert.equal(p.history(1).length,2);
    await wait(g,11*3600-300);
    assert.match(p.history(1).at(-1)!.text,/图书馆/);
    await wait(g,1);
    await g.catchUp();
    assert.equal(p.history(1).length,3);
    await p.send(2,"不用回复");
    assert.equal(p.history(2).length,1);
    assert.deepEqual(p.reminders(),[]);
    const next = await wait(g,5*3600+59);
    assert.deepEqual(next.maintenance.errors,[]);
    assert.deepEqual(next.maintenance.memory.failures,[]);
    assert.deepEqual(next.maintenance.cognition.failures,[]);
    const memory = g.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!;
    assert.match(JSON.stringify(memory.read("同桌")),/稍后回复/);
    assert.doesNotMatch(JSON.stringify(memory.read("班长")),/稍后回复/);
    assert.equal(p.calendar().date,"2025-04-09");
    assert.equal(p.reminders().length,1);
    await p.dismiss(p.reminders()[0].id);
    await g.close();
    g = await open(); p = g.phone!;
    assert.equal(p.history(1).length,3);
    assert.equal(p.inbox().find(t=>t.id===1)?.unread,2);
    assert.equal(p.reminders().length,0);
    await p.cancel(p.calendar().personal[0].id);
    assert.deepEqual(p.calendar().personal,[]);
  } finally { await g.close(); }
});

test("a follow-up supersedes a pending reply and a group cannot loop on its own messages",async()=>{
  const g=await openPlayerWorld(demoPhone());
  try {
    const p=await start(g);
    await p.send(1,"稍后再说");
    await p.send(1,"现在方便吗");
    assert.equal(p.history(1).length,3);
    await p.group("联络群",["同桌","班长","管理员"]);
    await p.send(4,"大家好");
    await wait(g,301);
    await g.catchUp();
    assert.equal(p.history(1).length,3);
    assert.equal(p.history(4).length,4);
    assert.deepEqual(new Set(p.history(4).map(m=>m.actor)), new Set([null,"同桌","班长","管理员"]));
  } finally { await g.close(); }
});

test("invalid destinations, noncontacts, duplicate members and impossible appointments do not commit",async()=>{
  const g=await openPlayerWorld(demoPhone());
  try {
    const p=g.phone!;
    await assert.rejects(p.send(1,"你好"),/opening_required/);
    await g.opening!.confirm({name:"乙",relationship:"new-student","private-note":"无"});
    await p.addContact("同桌");
    const count=g.host.history().length;
    await assert.rejects(p.group("新群",["同桌","班长"]));
    await assert.rejects(p.group("新群",["同桌","同桌"]));
    await assert.rejects(p.send(2,"无收件人"));
    await assert.rejects(p.send(1," "));
    await assert.rejects(p.plan("2025-04-31","12:00","不存在"));
    await assert.rejects(p.plan("2025-04-08","07:59","已过"));
    await assert.rejects(p.plan("2025-04-08","12:00","无来源",999));
    assert.equal(g.host.history().length,count);
  } finally { await g.close(); }
});

test("optional phone service can be omitted or independently replaced without changing the session",async()=>{
  const plain=await openPlayerWorld(demoCampus());
  try { assert.equal(plain.phone,undefined); } finally { await plain.close(); }
  const w=demoPhone();
  const alternate: PluginModule={id:"phone-alternate",version:"1.1.0",inject:[],provides:[PHONE_V1,PHONE_OPPORTUNITY],
    apply(ctx) {
      ctx.provide(PHONE_V1,{contacts:()=>[],inbox:()=>[],history:()=>[],reminders:()=>[],
        calendar:()=>({date:"2025-04-08",weekday:2,template:"rest",flags:{},activities:[],label:"替代日历",personal:[]})} satisfies PhoneV1);
      ctx.provide(PHONE_OPPORTUNITY,{eventTypes:["clock.advanced"],command:"phone.resolve",collect:()=>[],
        async decide(){return {kind:"decline"}}} satisfies OpportunityProviderV1);
    }};
  const g=await openPlayerWorld({...w,plugins:w.plugins.map(p=>p.module.id==="phone"?{module:alternate,config:null}:p)});
  try {
    await g.opening!.confirm({name:"乙",relationship:"new-student","private-note":"无"});
    assert.equal(g.phone!.calendar().label,"替代日历");
  }finally{await g.close()}
  await assert.rejects(openPlayerWorld({...w,plugins:w.plugins.filter(p=>p.module.id!=="phone")}),/plugin_dependency_missing/);
});
