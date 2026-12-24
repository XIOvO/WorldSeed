import {witnesses} from "../src/web/scene-tools.ts";
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import { activeScenes, adjudicate, advanceScene } from "../src/web/story.ts";
import { NPC_NAVIGATION_V1, type NpcNavigationV1 } from "../src/sdk/services/schedule.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readPackage } from "../src/worlds/wsp/store.ts";
import { calendarBrief, liveKnowledge } from "../src/worlds/wsp/live-knowledge.ts";
import { reviewStart } from "../src/adapters/scene-review.ts";
import { offlineOregairuClub, fillOregairuOpeningDefaults } from "../src/worlds/oregairu-club.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../src/sdk/services/story-rules.ts";

test("GM uses selected date, one optional lookup and final review", async () => {
  const pack = readPackage("examples/wsp-runtime");
  assert.equal(calendarBrief(pack, "2026-05-02T08:04:59").flags.ready, false);
  const timeline = calendarBrief(pack, "2026-05-02T08:05:00");
  assert.equal(timeline.flags.ready, true);
  const signal = new AbortController().signal;
  let calls = 0;
  const result = await reviewStart(
    { date: "2026-05-02", time: "08:05:00", location: "庭院", fields: [], timeline },
    "model",
    async (_, input) => {
      const data = JSON.parse(input);
      assert.equal(data.timeline.at, timeline.at);
      if (++calls === 1) return { lookup: "展演" };
      assert.ok(data.references.hits);
      return { profile: "学生", scene: "风吹过庭院。" };
    },
    signal,
    (q) => liveKnowledge(pack, timeline.at, q, null, signal),
  );
  assert.equal(result.profile, "学生");
  assert.equal(calls, 2);
});

test("Web story applies notice and chosen outcome in the selected timeline", async () => {
  const pack = readPackage("examples/wsp-runtime");
  pack.locations.find((l) => l.id === "hall")!.name = "侍奉部部室";
  for (const row of [...pack.hooks, ...pack.calendar])
    for (const k of ["opens", "closes", "at"])
      if (row[k])
        row[k] = row[k]
          .replace("2026-05-02", "2016-04-13")
          .replace("2026-05-03", "2016-04-14")
          .replace("2026-05-04", "2016-04-15");
  const world = offlineOregairuClub(pack);
  const ids = world.plugins.map((entry) => entry.module.id);
  assert.ok(ids.indexOf("story") >= 0 && ids.indexOf("story") < ids.indexOf("decision-v1-adapter"));
  const g = await openPlayerWorld(world);
  try {
    const date = "2016-04-13";
    await g.opening!.confirm(fillOregairuOpeningDefaults({ name: "测试者", "start-date": date }), undefined, {
      date,
      contacts: [],
    });
    const flags = g.host.service<StoryFlagsV1>(STORY_FLAGS_V1)!;
    assert.equal(flags.changes("ready").at(-1)?.value, true);
    assert.ok(!g.list().some((a) => a.id === "wsp.choose"));
    await g.explicit({ id: "time.wait", args: { seconds: "600" } });
    assert.ok(activeScenes(g).some((s) => s.id === "plan"));
    await g.storyEvent("wsp.choose", { id: "plan", result: "cut" });
    assert.equal(flags.changes("paper").at(-1)?.value, true);
  } finally {
    await g.close();
  }
});

test("Unmet calendar conditions prevent both dispatch and meeting notices", async () => {
  const pack = readPackage("examples/wsp-runtime");
  pack.locations.find((l) => l.id === "hall")!.name = "教室";
  pack.locations.find((l) => l.id === "gate")!.name = "职员室";
  pack.events.push({
    id: "visit", requires:["paper"],
    at: "2016-04-11T15:50:00",
    location: "gate",
    participants: ["yu", "lin"],
    text: "会面",
  });
  const g = await openPlayerWorld(offlineOregairuClub(pack));
  try {
    const date = "2016-04-11";
    await g.opening!.confirm(fillOregairuOpeningDefaults({ name: "测试者", "start-date": date }), undefined, {
      date,
      contacts: [],
    });
    const nav = g.host.service<NpcNavigationV1>(NPC_NAVIGATION_V1)!;
    assert.equal(nav.position("小羽"), "教室");
    await g.explicit({ id: "time.wait", args: { seconds: "1200" } });
    assert.equal(nav.position("小羽"), "教室");
    assert.equal(g.host.historySince(0).some(e=>e.type==="schedule.opened"),false);
  } finally {
    await g.close();
  }
});

test("A meeting moves actors off screen and only appears with the player present", async () => {
  const pack = readPackage("examples/wsp-runtime");
  pack.locations.find((l) => l.id === "hall")!.name = "教室";
  pack.locations.find((l) => l.id === "gate")!.name = "职员室";
  pack.events.push({
    id: "visit",
    at: "2016-04-11T15:50:00",
    location: "gate",
    participants: ["yu", "lin"],
    text: "会面",
  });
  const g = await openPlayerWorld(offlineOregairuClub(pack));
  try {
    const date = "2016-04-11";
    await g.opening!.confirm(fillOregairuOpeningDefaults({ name: "测试者", "start-date": date }), undefined, {
      date,
      contacts: [],
    });
    const nav = g.host.service<NpcNavigationV1>(NPC_NAVIGATION_V1)!;
    assert.equal(nav.position("小羽"), "教室");
    await g.explicit({ id: "time.wait", args: { seconds: "1200" } });
    assert.equal(nav.position("小羽"), "职员室");
    assert.equal(nav.position("小林"), "职员室");
    assert.deepEqual(activeScenes(g), []);
    const count = () => g.host.historySince(0).filter((e) => e.type === "schedule.opened").length;
    assert.equal(count(), 1);
    for (const destination of ["走廊", "职员室"]) {
      await g.explicit({ id: "navigation.move", args: { destination } });
      await g.explicit({ id: "time.continue", args: {} });
    }
    assert.ok(activeScenes(g).some((s) => s.id === "meeting:visit"));
    await g.storyEvent("wsp.introduce", { id: "meeting:visit", actor: "小羽", text: "你好。" });
    await g.storyEvent("wsp.react",{id:"meeting:visit",actor:"小林",text:"点了点头。"});
    await g.storyEvent("wsp.observe",{action:"点头",audience:JSON.stringify(["小羽"])});
    await assert.rejects(g.storyEvent("wsp.observe",{action:"点头",audience:JSON.stringify(["不在场的人"])}));
    assert.equal(witnesses(g.host.historySince(0),"小羽").length,1);
    assert.equal(witnesses(g.host.historySince(0),"小林").length,0);
    const dataDir=mkdtempSync(join(tmpdir(),"ws-scene-"));
    const file=join(dataDir,"scene-slices.json");
    const received:string[]=[];
    try {
      writeFileSync(file,JSON.stringify(["第一段","第二段"].map((content,i)=>({
        worldId:"fixture",eventId:"visit",order:i+1,content
      }))));
      const rt={dataDir,profile:{id:"fixture"},sceneReferences:{enabled:true},loadedWsp:pack,world:{},
        projectState:()=>({actors:["小羽","小林"],location:"职员室",opening:{},transcript:[]}),
        modelAccess:{openingDraft:async(_system:string,raw:string)=>{
          received.push(JSON.parse(raw).reference.content);
          return {actor:"小林",text:"下一项。",completed:true};
        }},recordMaintenance:()=>{}
      } as unknown as Parameters<typeof advanceScene>[0];
      await advanceScene(rt,g,undefined,undefined,"点头");
      await advanceScene(rt,g,undefined,undefined,"沉默");
      assert.deepEqual(received,["第一段","第二段"]);
    }finally{unlinkSync(file);rmdirSync(dataDir)}
    const intro=activeScenes(g).find(s=>s.id==="meeting:visit")!.intro!;
    assert.equal(intro.order,2);
    assert.equal(intro.finished,true);
    assert.equal(intro.text,"你好。");
    assert.equal(intro.recent?.[0].text,"点了点头。");
    await assert.rejects(g.storyEvent("wsp.react",{id:"meeting:visit",actor:"陌生人",text:"越界"}));
    await assert.rejects(
      g.storyEvent("wsp.introduce", { id: "meeting:visit", actor: "小羽", text: "你好。" }),
    );
    assert.equal(count(), 1);
  } finally {
    await g.close();
  }
});

test("Adjudication requires a permitted result and committed exchange with a participant", () => {
  const lines = [
    { index: 5, speaker: null, text: "这次我就不参加了。", location: "庭院" },
    { index: 6, speaker: "小羽", text: "好吧。", location: "庭院" },
  ];
  const decide = (result: string, witness = 6) =>
    adjudicate({ result, player: 5, witness }, ["pass"], lines, ["小羽"]);
  assert.equal(decide("pass"), "pass");
  assert.equal(decide("invented"), undefined);
  assert.equal(decide("pass", 5), undefined);
  assert.equal(decide("pass", 7), undefined);
  assert.equal(adjudicate({ result: "pass", player: 5, witness: 6 }, ["pass"], lines, ["小林"]), undefined);
});

import {travelRoute} from "../src/web/routes/gameplay.ts";
import {LOCATION_V1,type LocationV1} from "../src/sdk/services/location.ts";
import {TRAVEL_V1,type TravelV1} from "../src/sdk/services/timed-action.ts";
import {ruleInvitationDecision} from "../src/plugins/decision-v1-adapter/index.ts";

for(const accepted of [true,false]){
  test("two-edge joint route respects companion decision "+accepted,async()=>{
    const pack=readPackage("examples/wsp-runtime");
    pack.locations.find(l=>l.id==="hall")!.name="教室";
    pack.locations.find(l=>l.id==="gate")!.name="职员室";
    pack.events.push({id:"visit",at:"2016-04-11T15:50:00",location:"gate",participants:["yu","lin"],text:"会面"});
    const profile=offlineOregairuClub(pack);
    const game=await openPlayerWorld({...profile,plugins:profile.plugins.map(p=>
      p.module.id==="decision-v1-adapter"?{module:ruleInvitationDecision,config:{"小羽":{accepted,text:accepted?"走吧。":"不去。"}}}:p)});
    try{
      const date="2016-04-11";
      await game.opening!.confirm(fillOregairuOpeningDefaults({name:"测试者","start-date":date}),undefined,{date,contacts:[]});
      const nav=game.host.service<NpcNavigationV1>(NPC_NAVIGATION_V1)!;
      const place=game.host.service<LocationV1>(LOCATION_V1)!;
      const travel=game.host.service<TravelV1>(TRAVEL_V1)!;
      const rt={graph:{"走廊":["教室","职员室"]},recordMaintenance:()=>{},
        projectState:()=>({...place.view(),actors:travel.visible(),transcript:[]})} as unknown as Parameters<typeof travelRoute>[0];
      await travelRoute(rt,game,"教室",{continuous:true});
      assert.equal(place.current(),"教室");
      const state=await travelRoute(rt,game,"职员室",{continuous:true,companion:"小羽"});
      assert.equal(state.location,accepted?"职员室":"教室");
      assert.equal(nav.position("小羽"),state.location);
      assert.equal(travel.route(),null);
      const answers=game.host.historySince(0).filter(e=>e.type==="talk.invitation-answered");
      assert.equal(answers.length,1);
      assert.equal((answers[0].payload as {accepted:boolean}).accepted,accepted);
    }finally{await game.close()}
  });
}
