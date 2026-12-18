import {mkdirSync} from "node:fs";
import {join} from "node:path";
import {createInterface} from "node:readline";
import {profileCampus} from "./profile-demo.ts";
import {pastSession,withBackstory} from "./adapters/backstory.ts";
import type {PastTopic} from "./plugins/backstory/index.ts";

export function childhoodTopics(actor:string):PastTopic[]{
  const base={actor,relation:"childhood",period:"小学毕业前后"};
  return [
    {...base,id:"park",tier:"everyday",cues:["公园","小猫","子猫"],options:[
      {id:"cat",text:"放学后，两人曾在公园见到一只小猫。"},
      {id:"rain",text:"两人曾在公园的凉亭里避雨。"},
    ]},
    {...base,id:"letters",tier:"action",cues:["写信","通信","手紙"],options:[
      {id:"talk",text:"分别前，两人谈过以后通信的事。"},
      {id:"weekly",text:"分别前，玩家答应每周写一封信。"},
    ]},
    {...base,id:"farewell",tier:"major",cues:["告白","分别","告白した"],options:[
      {id:"confess",text:"分别前，玩家曾向对方告白。"},
    ]},
    {...base,id:"unsent",tier:"private",cues:["信","手紙"],options:[]},
  ];
}

async function main(){
  const demo=process.argv.includes("--demo");
  const dir=join("data","experiments","canon-past","demo");
  if(!demo) mkdirSync(dir,{recursive:true});
  const {school,profile}=profileCampus(undefined,true);
  const game=await school.open(withBackstory(profile,childhoodTopics("同桌")),demo?":memory:":join(dir,"play.sqlite"));
  const past=pastSession(game.host)!;
  function show(){
    for(const row of past.player.read()){
      const label=row.kind==="pending"?"待确认 "+row.topic+" "+row.option:row.kind==="fact"?"共同经历":row.kind==="account"?"我的印象":"我的秘密";
      console.log(label+"　"+row.period+"　"+row.text);
    }
  }
  async function handle(line:string){
    const [op,key,option]=line.split(/\s+/u);
    if(op==="查看")return show();
    if(op==="确认" || op==="拒绝"){
      await past.player.resolve(key,option,op==="确认");
      return show();
    }
    const text=line.slice(op.length).trim();
    if(op==="秘密")return past.player.remember("unsent","private",text);
    if(op==="印象")return past.player.remember("letters","account",text);
    if(op==="说" && text){
      await game.speak(text,["同桌"]);
      return console.log("对话已记录。离线演示使用固定回复。");
    }
    console.log("查看 | 确认 letters talk | 拒绝 farewell confess | 秘密 内容 | 印象 内容 | 说 内容 | 退出");
  }
  const input=demo?undefined:createInterface({input:process.stdin,output:process.stdout});
  const lines=input?.[Symbol.asyncIterator]();
  try{
    if(!game.player.current()){
      const plan=await game.player.propose({personal:{name:"水野澪",biography:"我和同桌从小认识。"}});
      console.log("原创校园样例　"+plan.date+"　"+plan.location+"　水野澪与同桌从小相识");
      if(!demo){
        console.log("输入「开始」确认此样例，其他输入退出。");
        if((await lines!.next()).value!=="开始")return;
      }
      await game.player.confirm(plan.id);
      await past.gm("park",async()=>({kind:"pick",option:"cat"}));
      await past.actor("同桌","letters",async()=>({kind:"account",text:"我记得当时说好每周都写信。"}));
      await past.gm("letters",async()=>({kind:"pick",option:"talk"}));
      await past.gm("farewell",async()=>({kind:"pick",option:"confess"}));
    }
    show();
    if(demo){
      for(const line of ["确认 letters talk","拒绝 farewell confess","秘密 我写过一封没寄出的信。","印象 我记得只说有空就写。","说 还记得那时谈过写信吗？","查看"]) await handle(line);
    } else {
      await handle("帮助");
      while(lines){
        const line=await lines.next();
        if(line.done || line.value.trim()==="退出")break;
        try{await handle(line.value.trim());}catch{console.log("请核对待确认的选项或输入内容。");}
      }
    }
  }finally{input?.close();await game.close();}
}
if(import.meta.main) await main();
