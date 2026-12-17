import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { demoPhone } from "./phone-demo.ts";
import { openSubtitledWorld, type LanguageView, type Subtitle } from "./adapters/canon/subtitles.ts";
import { piJapaneseDecision } from "./plugins/decision-pi/index.ts";
import { openPiSubtitles } from "./plugins/decision-pi/subtitles.ts";

const lines = {
  formal: "お待たせしました。こちらへどうぞ。",
  pun: "布団が吹っ飛んだ！",
  greet: "你好，很高兴认识你。",
  casual: "うん、また放課後にね。",
  book: "図書館で待ち合わせしない？",
};
const captions: Record<string,Subtitle> = {
  [lines.formal]: { text: "让您久等了，请往这边走。" },
  [lines.pun]: { text: "被子飞走啦！", note: { quote: "布団が吹っ飛んだ", explanation: "「布団」读作 futon，和「吹っ飛んだ」的 futtonda 谐音。" } },
  [lines.greet]: { text: lines.greet },
  [lines.casual]: { text: "嗯，放学后见。" },
  [lines.book]: { text: "要不要在图书馆碰头？" },
};

/** Local scripted responses through the real Pi request and validation path. */
export function rehearsal(inspect?: (system: string, prompt: string) => void) {
  const faux = fauxProvider({provider:"campus-rehearsal",models:[{id:"script"}],tokensPerSecond:100000});
  const respond: Parameters<typeof faux.setResponses>[0][number] = context => {
    faux.appendResponses([respond]);
    const prompt = String(context.messages[0].content);
    inspect?.(context.systemPrompt ?? "",prompt);
    const input = JSON.parse(prompt.trimEnd().split("\n").at(-1)!);
    if ("original" in input) return fauxAssistantMessage(JSON.stringify(captions[input.original] ?? {}));
    const { observation, actions } = input;
    const phone = actions[0].id === "message.send.v1";
    const text: string = phone ? JSON.parse(observation.playerText).messages.at(-1)?.[3] ?? "" : observation.playerText;
    const choice = text.includes("不用回复") ? "message.decline.v1" : text.includes("稍后回复") ? "message.later.v1" : null;
    const silent = choice && actions.some((a:{id:string}) => a.id === choice);
    const reply = text.includes("用中文") ? lines.greet : /双关|布団/.test(text) ? lines.pun :
      /敬语|敬語/.test(text) || observation.self.id === "班长" ? lines.formal :
      /图书馆|図書館/.test(text) ? lines.book : lines.casual;
    return fauxAssistantMessage(JSON.stringify(silent ? { capability:choice,args:{} } :
      { capability:actions[0].id, args:{ text:reply } }));
  };
  // Multiple projected lines can request captions concurrently.
  faux.setResponses(Array(16).fill(respond));
  const binding = {provider:faux.provider,mode:"offline" as const};
  const config = {provider:faux.provider.id,mode:"offline",model:"script"};
  const base = demoPhone();
  const profile = { ...base, plugins: base.plugins.map(p => p.module.id === "phone-offline" ?
    {module:piJapaneseDecision(binding),config} : p) };
  return {profile, binding, config, lines};
}

async function main() {
  const demo = process.argv.includes("--demo");
  const dir = join("data","experiments","canon-p5","campus");
  if (!demo) mkdirSync(dir,{recursive:true});
  const {profile,binding,config} = rehearsal();
  const translator = await openPiSubtitles(binding,config);
  try {
    const game = await openSubtitledWorld(profile,demo ? ":memory:" : join(dir,"save.sqlite"),{
      branch:"campus", version:"script-1", translate:translator.translate,
      directory:demo ? undefined : join(dir,"captions"), publicTerms:[["図書館","图书馆"]],
    });
    try {
      const phone = game.phone!, screen = game.subtitles;
      if (!game.opening!.current()) await game.opening!.confirm({name:"新同学",relationship:"new-student","private-note":"无"});
      for (const actor of ["同桌","班长"]) if (!phone.contacts().some(c=>c.actor===actor)) await phone.addContact(actor);
      if (!phone.inbox().some(t=>t.members.length>1)) await phone.group("读书会",["同桌","班长"]);
      const direct = phone.contacts().find(c=>c.actor==="同桌")!.thread;
      const group = phone.inbox().find(t=>t.members.length>1)!.id;
      let thread: number | undefined, view: LanguageView = "zh-first", notes = false;
      const modes = new Map<string,LanguageView>([["/中日","zh-first"],["/日中","original-first"],["/原文","original"],["/中文","zh"]]);
      const help = "切换 /当面 /私聊 /群聊   显示 /中日 /日中 /中文 /原文 /译注   /记录 /重译 /退出\n试试「请说个双关」「用中文打招呼」「说一句敬语」「去图书馆吗」";
      console.log("双语校园 · 离线固定回复 · 当前与同桌当面交谈\n"+help);
      async function show(start = 0) {
        const slice = () => screen.read(thread,view,notes).slice(start);
        if (view !== "original") await Promise.all(slice().filter(row=>row.status==="missing").map(row=>screen.request(row.id)));
        for (const row of slice()) {
          console.log((row.speaker ?? "我")+"　"+row.main+(row.secondary ? "\n　　"+row.secondary : "")+
            (row.note ? "\n　　译注　"+row.note : "")+(row.status==="failed" ? "（字幕失败，可用 /重译）" : ""));
        }
      }
      async function handle(input:string) {
        if (!input.trim()) return;
        if (input.startsWith("/")) {
          if (modes.has(input)) view = modes.get(input)!;
          else if (input === "/译注") notes = !notes;
          else if (["/群聊","/私聊","/当面"].includes(input)) {
            thread = input === "/群聊" ? group : input === "/私聊" ? direct : undefined;
            console.log("〔"+input.slice(1)+"〕");
          } else if (input === "/重译") {
            const last = screen.read(thread).findLast(row=>row.speaker!==null);
            if (last) await screen.request(last.id,true);
          } else if (input !== "/记录") return console.log(help);
          return show(Math.max(0,screen.read(thread).length-12));
        }
        const start = screen.read(thread).length;
        if (thread === undefined) await game.speak(input,["同桌"]);
        else await phone.send(thread,input);
        await show(start);
      }
      if (demo) {
        for (const line of ["/译注","请说个双关","用中文打招呼","/私聊","去图书馆吗","/群聊","我们图书馆见吧"]) await handle(line);
      } else {
        const rl = createInterface({input:process.stdin,output:process.stdout});
        try {
          for await (const line of rl) {
            if (line === "/退出") break;
            try { await handle(line); } catch { console.log("处理失败，可用 /记录 查看已提交的内容。"); }
          }
        } finally { rl.close(); }
      }
    } finally { await game.close(); }
  } finally { await translator.close(); }
}
if (import.meta.main) await main();
