import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { profileCampus } from "./profile-demo.ts";
import { createModelAccess } from "./adapters/model-access.ts";
import { createTrace, inspectWorld } from "./adapters/debug-panel.ts";

/** Explicit opt-in fixture. No save manager, disk persistence or network transport. */
export async function debugDemo(protocol:"json"|"hybrid"="json") {
  const {profile, school} = profileCampus(undefined, true);
  const trace = createTrace();
  const chat = fauxProvider({provider:"debug-local", models:[{id:"fixture"}], tokensPerSecond:100000});
  const access = createModelAccess({
    providers:{local:{provider:chat.provider, mode:"offline"}},
    models:{example:{provider:"local", model:"fixture"}}, defaultModel:"example", observe:trace.observe,
  });
  const game = await school.open({...profile, plugins:profile.plugins.map(p =>
    p.module.id === "phone-offline" ? access.character({protocol,onPresentation:trace.attachDemoParts}) : p)}, ":memory:");
  try {
    const plan = await game.player.propose({start:"classroom", personal:{
      name:"水野澪", biography:"我和小林从小认识。我即将转入本校。小林还不知道我要转学。"
    }});
    await game.player.confirm(plan.id);
    chat.setResponses(Array.from({length:20}, () => request => {
      const content = String(request.messages[0].content);
      if (protocol==="hybrid") {
        const phone=content.includes("<available_actions>message.");
        const ask=content.includes("<player_input>昨天读书会的暗号是什么？</player_input>");
        const remembered=/<memory>[^<]*海棠/.test(content);
        const reply=ask ? (remembered?"我记得，是海棠。":"我不记得了。") : "好，放学后一起去。";
        return fauxAssistantMessage(phone ? "<reply><message>"+reply+"</message></reply>" :
          "<reply><action>轻轻点头。</action><dialogue>"+reply+"</dialogue></reply>");
      }
      const lines = content.trim().split("\n").map(line => JSON.parse(line));
      const {actions, observation} = lines.at(-1);
      const remembered = lines.some(row => row.source === "world.context-source.recall.v1" && row.text.includes("海棠"));
      const text = observation.playerText.includes("暗号是什么") ?
        (remembered ? "我记得，是海棠。" : "我不记得了。") : "好，放学后一起去。";
      return fauxAssistantMessage(JSON.stringify({capability:actions[0].id,args:{text}}));
    }));
    for (const [i,text] of ["放学后一起去借书吧。","昨天读书会的暗号是什么？","读书会今天还在图书馆吗？"].entries()) {
      if (i) await game.explicit({id:"time.wait", args:{seconds:"86400"}});
      await game.speak(text, ["同桌"]);
      if (!i) {
        await game.phone!.addContact("同桌");
        await game.phone!.send(1, "读书会的暗号是海棠，集合地点在图书馆。");
      }
    }
    const roster = ["同桌","班长","管理员"];
    const snapshots = roster.map(a => inspectWorld(game.host, trace, roster, null, a));
    return (actor?:string) => snapshots.find(s => s.actor === actor) ?? snapshots[0];
  } finally { await game.close(); }
}
