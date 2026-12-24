import {createInterface} from "node:readline";
import {mkdirSync} from "node:fs";
import {object} from "../../sdk/index.ts";
import {LOCATION_V1,type LocationV1} from "../../sdk/services/location.ts";
import {WORLD_CLOCK_V1,type WorldClockV1} from "../../sdk/services/world-clock.ts";
import {NPC_NAVIGATION_V1,type NpcNavigationV1} from "../../sdk/services/schedule.ts";
import {openPlayerWorld} from "../../adapters/player-world.ts";
import {load,readPackage} from "./store.ts";
import {offlineProfile} from "./offline.ts";
import {openSession} from "./session.ts";
import {startInspector} from "../../adapters/debug-http.ts";
import {resumeCampaign} from "./campaign.ts";

async function play(){
  const args=process.argv.slice(2),integrated=args.includes("--session"),debug=args.includes("--debug");
  const [id,version,preset,slot="main"]=args.filter(a=>!["--session","--debug","--campaign"].includes(a));
  const db=process.env.WSP_DB||"data/world-packages.sqlite";
  const campaign=args.includes("--campaign")?resumeCampaign(db,"data/campaigns",id):null;
  if(!campaign&&((id&&(!version||!preset))||!/^[a-zA-Z0-9-]{1,32}$/.test(slot))) throw Error("world:play -- <id> <version> <preset> [slot]");
  const pack=campaign?.pack??(id?load(db,id,version):readPackage("examples/wsp-runtime"));
  const opening=campaign?.preset??preset??"morning";
  const file=(pin:string)=>id?"data/wsp-saves/"+pin+"-"+slot+".sqlite":":memory:";
  if(id) mkdirSync("data/wsp-saves",{recursive:true});
  const session=campaign?await campaign.open():integrated?await openSession(pack,opening,file):null;
  const legacy=session?null:offlineProfile(pack,opening);
  const game=session?.game??await openPlayerWorld(legacy!,file(legacy!.id));
  let inspector:Awaited<ReturnType<typeof startInspector>>|undefined;
  let pending:string|undefined;
  const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
  const output=(s:string)=>console.log(s.replace(/[\x00-\x1f\x7f-\x9f]/g," "));
  const act=(id:string,args:Record<string,string>={})=>game.explicit({id,args});
  const clock=game.host.service<WorldClockV1>(WORLD_CLOCK_V1)!;
  const map=game.host.service<LocationV1>(LOCATION_V1)!;
  const npc=game.host.service<NpcNavigationV1>(NPC_NAVIGATION_V1)!;
  const actors=pack.presets.find(p=>p.id===opening)!.characters as string[];
  function display(){
    if(!game.opening!.current()){output("请输入玩家姓名");return [];}
    const {date,time,activity}=clock.view(),{location,exits}=map.view();
    const present=pack.characters.filter(a=>actors.includes(a.id)&&npc.position(a.name)===location);
    output([date,time,location,"可前往 "+exits.join("、"),"在场 "+present.map(a=>a.name).join("、"),activity?.label].join("  "));
    const field=game.list().find(a=>a.id==="wsp.choose")?.fields[0];
    const options=field?.kind==="choice"?field.options:[];
    options.forEach((o,i)=>output((i+1)+"  "+o.label));
    return options;
  }
  try{
    if(debug&&session){
      inspector=await startInspector("web/dist",session.snapshot);
      output("本机只读调试面板（链接含访问令牌，请勿分享） "+inspector.url);
    }
    output(pack.manifest[0].title+" | 离线固定回复 | "+(campaign?"独立存档 "+id:id?"自动存档 "+slot:"临时体验，退出不保存"));
    if(campaign) output(campaign.record.name+" · "+campaign.record.draft.profile);
    output("前往 地点 / 等待 秒数 / 对话 角色 内容 / 继续 / 输入选项数字 / 退出");
    if(session) output("试试「我想去社团室」「等5分钟」「我选剪纸」，再输入 确认 或 取消。另支持「小羽，早」「加好友 小羽」「私信 小羽 内容」「手机」「记录 小羽」。");
    let options=display();
    for await(const line of lines){
      const input=line.trim();
      if(input==="退出") break;
      try{
        const before=game.host.history().length;
        const [cmd,arg,...words]=input.split(/\s+/);
        const addressed=session?.roster.find(a=>input.startsWith(a+"，")||input.startsWith(a+"："));
        if(!game.opening!.current()) await game.opening!.confirm({name:input});
        else if(pending){
          if(input==="确认"){
            const token=pending;pending=undefined;
            await game.confirm(token);
            if(clock.view().activity) await act("time.continue");
          }else if(input==="取消"){game.cancel(pending);pending=undefined;output("已取消");}
          else output("请先输入 确认 或 取消");
        }
        else if(session&&input==="手机"){
          const inbox=game.phone!.inbox();
          if(!inbox.length) output("尚未添加联系人");
          for(const t of inbox) output(t.title+" · "+t.unread+" 条未读　"+(t.latest?.text??""));
        }
        else if(session&&cmd==="加好友"&&arg){
          if(!session.roster.includes(arg)||npc.position(arg)!==map.current()) throw Error("请在角色在场时交换联系方式");
          await game.phone!.addContact(arg);output("已添加 "+arg);
        }
        else if(session&&arg&&(cmd==="记录"||cmd==="私信")){
          const c=game.phone!.contacts().find(c=>c.actor===arg);
          if(!c) throw Error("请先添加联系人");
          if(cmd==="私信") await game.phone!.send(c.thread,words.join(" "));
          else{
            for(const m of game.phone!.history(c.thread)) output(m.date+" "+m.time+" "+(m.actor??"我")+"："+m.text);
            await game.phone!.read(c.thread);
          }
        }
        else if(addressed) await game.speak(input.slice(addressed.length+1),[addressed]);
        else if(cmd==="等待"&&arg&&/^\d+$/.test(arg)&&!words.length) await act("time.wait",{seconds:arg});
        else if(cmd==="继续") await act("time.continue");
        else if(cmd==="前往"&&arg){
          await act("navigation.move",{destination:input.slice(cmd.length).trim()});
          if(clock.view().activity) await act("time.continue");
        }else if(cmd==="对话"&&arg&&words.length) await game.speak(words.join(" "),[arg]);
        else if(/^[1-9]\d*$/.test(input)&&options[Number(input)-1])
          await act("wsp.choose",{choice:options[Number(input)-1].value});
        else if(session){
          const intent=await game.interpret(input);
          if(intent.kind==="confirmation"){
            pending=intent.preview.id;
            const action=intent.preview.action;
            const description=action.id==="time.wait"?"等待 "+action.args.seconds+" 秒":
              action.id==="navigation.move"?"前往 "+action.args.destination:
              options.find(o=>o.value===action.args.choice)?.label??action.id;
            output("拟执行 "+description+"　确认 / 取消");
          }else output("没有识别到明确行动，请使用上述命令或「角色名，内容」。");
        }else output("请输入可用命令或选项数字。");
        for(const event of game.host.history().slice(before)){
          if(event.type==="phone.posted"){
            const m=object(event.payload);
            output("手机 · "+(m.actor??"我")+"："+m.text);
          }
          if(event.type==="talk.spoke") output(String(object(event.payload).reply));
          if(event.type==="wsp.chosen") output(pack.outcomes.find(o=>o.id===object(event.payload).result)!.text);
        }
      }catch(e){output(e instanceof Error?e.message:"操作无效");}
      options=display();
    }
  }finally{lines.close();await inspector?.close();await game.close();}
}
play().catch(e=>{console.error(e.message);process.exitCode=1;});
