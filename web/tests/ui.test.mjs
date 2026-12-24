import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { formatMessagePreview } from "../src/phone/messages.ts";
import { matchesPreset } from "../src/models/sampling.ts";

test("message previews distinguish sticker ids from prose", () => {
  assert.match(formatMessagePreview("[sticker:yui_yahallo]"), /呀哈喽/);
  assert.equal(formatMessagePreview("[sticker:missing]"), "[sticker:missing]");
  assert.equal(
    formatMessagePreview("[sticker:usr_" + "a".repeat(28) + "]", "abc"),
    "[贴图] abc",
  );
});
test("sampling preset matching respects output limit and tolerance", () => {
  assert.ok(matchesPreset({ temperature: 0.701 }, {}));
  assert.ok(!matchesPreset({ maxTokens: 1024 }, {}));
});
test("phone components render fallback, group and disabled timeline", async (t) => {
  const vite = await createServer({
    configFile: false,
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    esbuild: { jsx: "automatic" },
  });
  t.after(() => vite.close());
  const { Avatar } = await vite.ssrLoadModule("/src/components/Avatar.tsx");
  const { Timeline } = await vite.ssrLoadModule("/src/components/Timeline.tsx");
  const render = (component, props) =>
    renderToStaticMarkup(createElement(component, props));
  assert.match(render(Avatar, { name: "新人" }), />新</);
  assert.match(render(Avatar, { name: "雪之下雪乃" }), /<img/);
  assert.doesNotMatch(
    render(Avatar, { name: "雪之下雪乃", isGroup: true }),
    /<img/,
  );
  assert.match(render(Timeline, { phone: { contacts: [] } }), /未启用动态/);
});

test("extracted model and phone panels render without contacting providers", async t => {
  const vite = await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},optimizeDeps:{noDiscovery:true},esbuild:{jsx:"automatic"}});
  t.after(()=>vite.close());
  async function render(name, props) {
    const module = await vite.ssrLoadModule("/src/components/"+name+".tsx");
    return renderToStaticMarkup(createElement(module[name.split("/").at(-1)],props));
  }
  const props={draft:{decision:{enabled:true},embedding:{enabled:true}},view:{keys:{decision:{hasKey:false},embedding:{hasKey:false}}},keyDraft:"",testing:null};
  const life=await render("LifeReview",{draft:{options:{locations:["家"],items:["学生证"],actors:[{name:"家人",location:"家"}]},relationships:[],location:"家",home:"家",identity:"学生",routine:"",item:"学生证"}});
  assert.match(life,/在场角色.*家人/);
  assert.match(life,/补充关系/);
  const item={id:"note",portable:true,at:{kind:"actor",id:"玩家"},owner:"玩家"};
  const buttons=await render("ItemActions",{item,inventory:{carried:[item],nearby:[],offers:[],lent:[]},actors:["同学"]});
  assert.match(buttons,/赠送给同学/);
  assert.match(buttons,/放下/);
  const tools=await render("WorldTools",{answers:{"opening-profile":"测试档案","known-family":JSON.stringify({actor:"家人",shared:"共同回忆"})}});
  assert.match(tools,/共同回忆/);
  const entry=await render("OpeningReview",{form:{fields:[]},answers:{},busy:false,reuse:()=>{}});
  assert.match(entry,/生成开局档案/);
  assert.match(entry,/沿用上一存档/);
  assert.match(entry,/离线整理/);
  for(const uiTheme of ["cloud","tea"]){
    const first=await render("DialogueBox",{uiTheme,openingScene:"窗边有一杯茶。",hasActors:true});
    assert.match(first,/窗边有一杯茶/);
    assert.doesNotMatch(first,/放学后的/);
  }
  const picker=await render("models/ProviderPicker",{url:"https://api.deepseek.com"});
  for(const name of ["DeepSeek","Claude","Cohere","Gemini","Workers AI","Ollama","自定义"]) assert.ok(picker.includes(name));
  const vectors=await render("models/ProviderPicker",{embedding:true});
  assert.match(vectors,/硅基流动/);
  assert.doesNotMatch(vectors,/Claude|DeepSeek/);
  assert.match(await render("models/DecisionSettings",props),/测试决策模型连接/);
  assert.match(await render("models/EmbeddingSettings",props),/测试 Embedding/);
  assert.match(await render("phone/Music",{bgmList:[],bgmMuted:true}),/暂无曲目/);
  assert.match(await render("phone/Album",{illustrations:["/photo.png"]}),/photo.png/);
});
