import { mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { schoolProfile, personalFields, ties, type ProfileInput } from "./adapters/player-profile.ts";
import { demoPhone } from "./phone-demo.ts";
import { OPENING_STORY_FACTS } from "./plugins/opening/story-facts.ts";
import type { WorldProfile } from "./sdk/index.ts";
import type { StoryFactsV1 } from "./sdk/services/story.ts";
import { worldOpeningWithProfile } from "./plugins/opening/index.ts";

const people = [
  {actor:"同桌",key:"relationship",label:"同桌",aliases:["小林"]},
  {actor:"班长",key:"monitor",label:"班长",aliases:["林班长"]},
  {actor:"管理员",key:"librarian",label:"管理员",aliases:["图书管理员"]},
];
export function profileCampus(capture?:(actor:string,prompt:string)=>void, linked=false) {
  const school=schoolProfile(people,[{id:"classroom",label:"教室",location:"教室"},
    {id:"library",label:"图书馆",location:"图书馆"}],linked?{childhood:"relationship",sister:"librarian"}:undefined);
  const base=demoPhone(capture);
  const profile={...base,id:linked?"linked-player-campus":"custom-player-campus",plugins:base.plugins.map((p):WorldProfile["plugins"][number]=>{
    if (p.module.id==="world-opening") return {module:worldOpeningWithProfile,config:school.config};
    // The original demo's old-friend story is not part of the custom background.
    if (p.module.id==="opening-story-facts") return {...p,config:linked?{
      "transfer-planned":{at:"2025-04-08T08:00:00",when:{transfer:"yes"}},
      "family-visits":{at:"2025-04-08T08:00:00",when:{visits:"yes"}},
    }:{}};
    return p;
  })};
  return {school,profile};
}

async function main() {
  const demo=process.argv.includes("--demo");
  const gm=process.argv.includes("--gm");
  const linked=gm || process.argv.includes("--links");
  const dir=join("data","experiments",gm?"canon-gm":linked?"canon-links":"canon-profile","demo");
  if (!demo) mkdirSync(dir,{recursive:true});
  const {school,profile}=profileCampus(undefined,linked);
  const game=await school.open(profile,demo?":memory:":join(dir,"player.sqlite"),gm?{preferences:[
    {start:"classroom",from:"07:00:00",until:"15:00:00"},
    {start:"library",from:"15:00:00",until:"18:00:00"},
  ]}:{});
  const {player}=game;
  const draft:ProfileInput={personal:{name:""},start:"classroom",decisions:{}};
  let token:string|undefined;
  let choseStart=false;
  const proposed=new Map<string,string>();
  function clearSuggestions(){
    for(const key of proposed.keys()){
      if(draft.decisions) delete draft.decisions[key];
      if(draft.followUps) delete draft.followUps[key];
    }
    proposed.clear();
  }
  const help="姓名 水野澪  |  年龄 17  |  年级 高二  |  班级 F班  |  地点 教室或图书馆\n"+
    "另可填写性别、外貌、社团、住所、家庭背景、身世。示例「身世 我和同桌从小认识，小学毕业后搬家分开。我住在班长家附近。」\n"+
    "关系 同桌 从小相识  |  经历 同桌 小学毕业后搬家分开  |  联络 同桌 失联  |  取消  |  预览  |  确认  |  退出\n"+
    "改写身世会重置手动关系，改选关系会清空该人的经历和联络。\n"+
    "对象为同桌、班长、管理员。关系可选 "+ties.map(t=>t.label).join("、")+"。联络可选 保持、失联、未定。";
  const topics=new Map([["转学","transfer"],["往来","visits"],["往来知情","visits-known"],["转学知情","notice"]]);
  async function review(generate=false) {
    token=undefined;
    if(generate) clearSuggestions();
    const generated=generate?await player.propose({...draft,start:choseStart?draft.start:undefined}):undefined;
    const plan=generated??player.preview(draft);
    if(generated) {
      Object.assign(draft,generated.draft);
      for(const change of generated.changes) proposed.set(change.key,change.evidence);
      console.log("GM 开局草案　"+(generated.origin==="player"?"沿用玩家指定地点":generated.origin==="preference"?"按当前时段推荐地点":"采用模板起点"));
    }
    token=plan.id;
    console.log("拟定起点　"+plan.date+" "+plan.time+"　"+plan.location);
    for(const [key,label] of Object.entries(personalFields)) if(plan.answers[key]) console.log(label+"　"+plan.answers[key]);
    for(const row of plan.selections) {
      const seen=plan.audience.find(a=>a.actor===row.actor)!.grants;
      console.log(row.label+"　"+row.description+(proposed.has(row.key)?"（GM 建议，依据「"+proposed.get(row.key)+"」）":row.manual?"（手动指定）":"")+
        (row.evidence.length?"　依据「"+row.evidence.map(e=>e.evidence).join("、")+"」":""));
      console.log("　此人将获知　"+(seen.map(g=>[g.fact,...g.fields.map(f=>f.field+"="+f.value)].join(" ")).join(" / ")||"无新增信息"));
    }
    if (plan.related) console.log("关联关系　"+plan.related.label+"　"+plan.related.selection.description+
      "（用「关系 "+plan.related.selection.label+" 旧识」等修改）");
    for (const q of plan.prompts) {
      const title=[...topics].find(([,id])=>q.id===id)![0];
      console.log("关联问题　"+title+"　"+q.label+"　"+(q.answer==="yes"?"是":q.answer==="no"?"否":"未定")+
        (q.recipient?"（选是会告知"+q.recipient+"）":"（仅世界事实）")+
        (proposed.has(q.id)?"　GM 依据「"+proposed.get(q.id)+"」":""));
    }
    for (const event of plan.events) console.log("时间线线索（分享范围见上方）　"+event.kind+"　"+event.evidence);
    for (const text of plan.unassigned) if(![...proposed.values()].includes(text)) console.log("仅保留在身世　"+text);
    console.log("输入「确认」保存开局，或继续修改后重新预览。");
  }
  async function handle(line:string) {
    if (gm && line==="拟案") return review(true);
    if (line==="预览") return review();
    if (line==="确认") {
      if (!token) throw Error("请先预览。");
      await player.confirm(token);
      return;
    }
    player.cancel();token=undefined;
    if (line==="取消") {
      clearSuggestions();
      return console.log("预览已取消，未写入存档。");
    }
    const key=line.split(/\s+/u,1)[0], value=line.slice(key.length).trimStart();
    if(!value) return console.log(help);
    if (linked && topics.has(key)) {
      if(!["是","否","未定"].includes(value)) throw Error("请选择是、否或未定。");
      const id=topics.get(key)!;
      proposed.delete(id);
      const answers=draft.followUps??={};
      if(value==="未定") delete answers[id];
      else answers[id]=value==="是"?"yes":"no";
      if (value!=="是" && id==="transfer") {delete answers.notice;proposed.delete("notice");}
      if (value!=="是" && id==="visits") {delete answers["visits-known"];proposed.delete("visits-known");}
      return;
    }
    if (key==="地点") {
      if(!["教室","图书馆"].includes(value)) throw Error("请选择教室或图书馆。");
      choseStart=true;
      draft.start=value==="教室"?"classroom":"library";
      return;
    }
    const field=key==="身世"?"biography":Object.keys(personalFields).find(k=>personalFields[k as keyof typeof personalFields]===key);
    if(field) {
      if (field==="biography") {draft.decisions={};draft.followUps={};proposed.clear();}
      Object.assign(draft.personal,{[field]:value});
      return;
    }
    const who=people.find(p=>p.label===value.split(/\s+/u,1)[0]);
    if (!who) throw Error("请选择同桌、班长或管理员。");
    const data=value.slice(who.label.length).trimStart();
    if(key==="关系"){
      const choice=ties.find(t=>t.label===data);
      if(!choice) throw Error("关系选项无效。");
      if (linked && who.key==="relationship" && choice.id!=="childhood" && draft.followUps) {
        for(const key of ["visits","visits-known","notice"]) proposed.delete(key);
        delete draft.followUps.visits;
        delete draft.followUps["visits-known"];
        delete draft.followUps.notice;
      }
      proposed.delete(who.key);
      draft.decisions![who.key]={relation:choice.id};
      return;
    }
    const decision=draft.decisions![who.key];
    if(!decision) throw Error("请先手动指定该角色的关系，再填写经历或联络情况。");
    if(key==="经历" || key==="联络") proposed.delete(who.key);
    if(key==="经历") decision.shared=data;
    else if(key==="联络" && ["保持","失联","未定"].includes(data))
      decision.contact=data==="未定"?undefined:data==="保持"?"in-touch":"lost-touch";
    else throw Error("命令无效。");
  }
  try {
    if(!player.current()){
      console.log("原创校园 · 玩家档案离线验证");
      if(demo) {
        if(gm) {
          for(const line of ["姓名 水野澪","身世 我和同桌从小认识，小学毕业后搬家分开。管理员也认识我。我即将转入本校。同桌还不知道我要转学。",
            "拟案","往来 是","往来知情 否","预览","确认"]) await handle(line);
        } else for(const line of ["姓名 水野澪","年龄 17","身世 我和同桌从小认识，小学毕业后搬家分开。我住在班长家附近。"+(linked?"":"管理员是我母亲的妹妹。"),
          ...linked?["关系 管理员 旧识","往来 是","往来知情 否","转学 是","转学知情 是"]:[],
          "关系 同桌 从小相识","经历 同桌 小学毕业后搬家分开","预览","确认"]) await handle(line);
      } else {
        console.log(help);
        if(gm) console.log("填写姓名和身世后输入「拟案」。例如「身世 我和同桌从小认识。管理员也认识我。我即将转入本校。」可改选后输入「预览」，或再次「拟案」。只有「确认」会保存。");
        if (linked) console.log("本例中管理员是同桌的姐姐。先填身世并预览，再按提示回答，例如「往来 是」「往来知情 否」「转学 是」「转学知情 是」。可留空或填「未定」。修改身世会重置关联问题。");
        const rl=createInterface({input:process.stdin,output:process.stdout});
        try {
          for await(const line of rl){
            if(line==="退出") return;
            try {await handle(line.trim());} catch(error) {
              const message=error instanceof Error?error.message:"档案无效";
              const who=people.find(p=>message==="profile_conflict:"+p.key);
              if(message.startsWith("gm_conflict:")) console.log("身世里对同一问题有相反的说法，请改写或手动选择后重新拟案。");
              else if (who) console.log("身世里关于"+who.label+"的说法不一致。请修改身世或手动指定该人的关系。");
              else if (message==="profile_age_invalid") console.log("年龄请填写一到三位正整数。");
              else if (message==="opening_unshared_detail") console.log("只有相识的角色才能填写共同经历或联络情况。");
              else if (linked && message==="opening_answers_invalid" && Object.keys(draft.followUps??{}).length)
                console.log("请检查姓名及档案。往来和知情问题仅适用于从小相识，知情还需对应事实为是。可填「未定」清除答案。");
              else if (message==="opening_answers_invalid") console.log("请填写姓名，检查是否有空白、超长或无效字段。");
              else console.log(message);
            }
            if(player.current()) break;
          }
        } finally {rl.close();}
      }
    }
    const saved=player.current();
    if(saved && linked) {
      const facts=game.host.service<StoryFactsV1>(OPENING_STORY_FACTS)!;
      console.log("剧情可用的肯定事实　"+(["transfer-planned","family-visits"].filter(id=>facts.occurredAt(id))
        .map(id=>id==="transfer-planned"?"转学计划":"两家曾有往来").join("、")||"无"));
    }
    if(saved) console.log("开局档案　"+saved.answers.name+"　"+saved.date+" "+saved.time+"　"+saved.location+"　联系人 "+game.phone!.contacts().length);
  } finally {await game.close();}
}
if(import.meta.main) await main();
