import { createInterface } from "node:readline";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openPlayerWorld } from "./adapters/player-world.ts";
import { mockTypedDecision } from "./plugins/typed-decision-mock/index.ts";
import { cif04Campus } from "./worlds/cif04-campus.ts";
import { withCharacterPerception } from "./worlds/perception.ts";
import { withPhone } from "./worlds/phone.ts";
import { campusCalendar } from "./worlds/calendar-campus.ts";
import { object, type WorldProfile } from "./sdk/index.ts";
import { CONTEXT_V1, type ContextV1 } from "./sdk/services/context.ts";
import { DECISION_V1, type DecisionV1 } from "./sdk/services/turn.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "./sdk/services/world-clock.ts";
import { type EventDailyBrief, DAILY_GENERATOR_V3, COGNITION_REVIEW_V4, IDENTITY_AUDIT_V3 } from "./sdk/services/event-consumers.ts";

function provider(id:string,key:string,value:object): WorldProfile["plugins"][number] {
  return {module:{id,version:"1",inject:[],provides:[key],apply(ctx){ctx.provide(key,value)}},config:null};
}

/** Offline, deterministic campus demonstration. The phone itself uses the world's DecisionV1. */
export function demoCampus(capture?: (actor:string,prompt:string)=>void) {
  return cif04Campus({module:{
    id:"phone-offline",version:"1",inject:[CONTEXT_V1],provides:[DECISION_V1],
    apply(ctx) {
      const builder = ctx.get(CONTEXT_V1) as ContextV1;
      ctx.provide(DECISION_V1,{async decide(o,actions): ReturnType<DecisionV1["decide"]> {
        capture?.(o.self.id,builder.build(o,actions).prompt);
        const input = actions[0].id === "message.send.v1" ? JSON.parse(o.playerText) : undefined;
        const latest = input?.messages.at(-1)?.[3] ?? "";
        if (latest.includes("稍后") && actions.some(a=>a.id==="message.later.v1")) return {capability:"message.later.v1",args:{}};
        if (latest.includes("不用回复") && !input?.reason.includes("想约") && actions.some(a=>a.id==="message.decline.v1")) return {capability:"message.decline.v1",args:{}};
        const proactive = input?.reason.includes("想约");
        const text = proactive ? "明天放学一起去图书馆吗？" : o.self.id==="班长" ? "收到，我会记下来的。" :
          o.self.id==="管理员" ? "欢迎来阅览室。" : "好呀，回头见！";
        return {capability:actions[0].id,args:{text}};
      }} satisfies DecisionV1);
    },
  },config:null},{module:mockTypedDecision(()=>{throw Error("explicit_only")}),config:null},
  provider("offline-diary",DAILY_GENERATOR_V3,{fits:()=>true,async generate(brief:EventDailyBrief) {
    const entries = brief.evidence.filter(e=>e.sourceType==="phone.posted").map(e=>{
      const m = object(e.payload);
      return {content:"手机会话 "+m.thread+" · "+(m.actor??"玩家")+" 发来 “"+m.text+"”",
        importance:0.5,emotions:[],cues:["手机"],evidenceIds:[e.id]};
    });
    return {entries,summary:entries.length ? "今天有 "+entries.length+" 条手机消息。" : ""};
  }}),
  provider("offline-review",COGNITION_REVIEW_V4,{async assess(){return {l2:{impacts:[],knowledge:[]},identityImpacts:[]}},
    async revise(){return []},async proposeIdentityBatch(){return []}}),
  provider("offline-audit",IDENTITY_AUDIT_V3,{async auditBatch(){throw Error("unexpected_audit")}}));
}
export function demoPhone(capture?: (actor:string,prompt:string)=>void) {
  return withPhone(withCharacterPerception(demoCampus(capture)),[
    {actor:"同桌",name:"同桌",outreach:{hour:19,reason:"想约对方明天去图书馆，可以选择不发"}},
    {actor:"班长",name:"班长"},{actor:"管理员",name:"图书管理员"},
  ],{...campusCalendar,activities:[...campusCalendar.activities,
    {id:"reading",date:"2025-04-09",time:"16:30",title:"读书会",public:true}]});
}

async function main() {
  const demo = process.argv.includes("--demo");
  const dir = join("data","phone");
  if (!demo) mkdirSync(dir,{recursive:true});
  const game = await openPlayerWorld(demoPhone(),demo ? ":memory:" : join(dir,"campus.sqlite"));
  const phone = game.phone!, clock = game.host.service<WorldClockV1>(WORLD_CLOCK_V1)!;
  try {
    if (!game.opening!.current()) await game.opening!.confirm({name:"新同学",relationship:"new-student","private-note":"无"});
    for (const actor of ["同桌","班长","管理员"]) {
      if (!phone.contacts().some(c=>c.actor===actor)) await phone.addContact(actor);
    }
    if (!phone.inbox().some(t=>t.members.length>1)) await phone.group("读书会",["同桌","班长"]);
    let active: number | undefined;
    const names = new Map(phone.contacts().map(c=>[c.actor,c.name]));
    const display = (id: number, since = 0) => {
      for (const m of phone.history(id).filter(m=>m.id>since))
        console.log("#"+m.id,m.date,m.time,m.actor===null ? "我" : names.get(m.actor),m.text);
    };
    const help = "列表  |  进入 会话号（直接输入消息，输入 /返回 离开）  |  查看 会话号  |  发 会话号 内容  |  建群 群名 同桌 班长  |  等 分钟\n日历 [日期]  |  添加 日期 时:分 标题  |  记下 消息号 日期 时:分 标题  |  取消 日程号  |  已知 日程号  |  退出";
    console.log("校园手机 · 离线演示（固定回复）\n"+help+"\n示例  发 4 明天有空吗？  或  发 1 稍后联系");
    async function run(input:string) {
      const before = new Map(phone.inbox().map(t=>[t.id,t.latest?.id ?? 0]));
      if (active !== undefined && input.trim()==="/返回") { active=undefined; input="列表"; }
      else if (active !== undefined) input=input.startsWith("/") ? input.slice(1) : "发 "+active+" "+input;
      const [op,...args]=input.trim().split(/\s+/);
      const id=Number(args[0]);
      switch(op) {
        case "列表": for (const t of phone.inbox()) console.log(t.id,t.title,"未读",t.unread,t.latest?.text??""); break;
        case "进入":
        case "查看": {
          const t=phone.inbox().find(t=>t.id===id);
          if (!t) throw Error("unknown_chat");
          if (op==="进入") {active=id;console.log("【"+t.title+"】直接发送文字，/等 5 推进时间，/返回 离开");}
          display(id);
          await phone.read(id); break;
        }
        case "发": await phone.send(id,args.slice(1).join(" ")); break;
        case "建群": await phone.group(args[0],args.slice(1)); break;
        case "等": await game.explicit({id:"time.wait",args:{seconds:String(id*60)}}); break;
        case "日历": {
          const d=phone.calendar(args[0]);
          console.log(d.date,"周"+"日一二三四五六"[d.weekday],d.label);
          for (const a of d.activities) console.log("公开",a.time,a.title);
          for (const a of d.personal) console.log("个人",a.id,a.time,a.title);
          break;
        }
        case "记下": await phone.plan(args[1],args[2],args.slice(3).join(" "),id); break;
        case "添加": await phone.plan(args[0],args[1],args.slice(2).join(" ")); break;
        case "取消": await phone.cancel(id); break;
        case "已知": await phone.dismiss(id); break;
        default: console.log(help);
      }
      for (const t of phone.inbox()) {
        if (!t.latest || t.latest.id <= (before.get(t.id)??0)) continue;
        if (t.id===active) {
          display(t.id,before.get(t.id));
          if (t.unread) await phone.read(t.id);
        } else if (t.unread && t.latest.actor!==null) console.log("新消息 ·",t.title,"("+t.unread+")",t.latest.text);
      }
      const {date,time}=clock.view();
      console.log(date,time,"未读",phone.inbox().reduce((n,t)=>n+t.unread,0));
      for(const a of phone.reminders()) console.log("提醒",a.id,a.date,a.time,a.title);
    }
    await run("列表");
    if (demo) {
      for (const cmd of ["发 1 稍后回复","发 4 明天见","查看 4","等 5","查看 1","记下 1 2025-04-09 16:00 去图书馆","日历 2025-04-09","等 655","查看 1"]) {
        console.log("> "+cmd); await run(cmd);
      }
    } else {
      const rl=createInterface({input:process.stdin,output:process.stdout});
      try {
        for await(const line of rl) {
          if (line.trim()==="退出") break;
          try { await run(line); } catch { console.log("操作失败，请检查会话号、成员或日期时间。"); }
        }
      } finally { rl.close(); }
    }
  } finally { await game.close(); }
}
if (import.meta.main) await main();
