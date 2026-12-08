import { openPlayerWorld } from "./adapters/player-world.ts";
import { mockTypedDecision } from "./plugins/typed-decision-mock/index.ts";
import type { PluginModule } from "./sdk/index.ts";
import { DECISION_V1, type ActionChoice, type DecisionV1 } from "./sdk/services/turn.ts";
import { evidenceCampus } from "./worlds/evidence-campus.ts";
import { gmCampus } from "./worlds/gm-campus.ts";

const decline = process.argv.includes("--decline");
const decision: PluginModule = {
  id: "gm-demo-offline-decision", version: "1.0.0", inject: [], provides: [DECISION_V1], apply(ctx) {
    ctx.provide(DECISION_V1, { async decide(_observation, options): Promise<ActionChoice> {
      if (options.some(option => option.id === "message.send.v1")) {
        if (decline) return { capability: "message.decline.v1", args: {} };
        return { capability: "message.send.v1", args: { text: "明早要一起去图书馆吗？" } };
      }
      return { capability: "dialogue.speak.v1", args: { text: "早，你也这么早就来了。" } };
    } } satisfies DecisionV1);
  },
};
const typed = mockTypedDecision(() => { throw Error("demo_uses_explicit_actions"); });
const game = await openPlayerWorld(gmCampus(evidenceCampus({ module: decision, config: null }), { module: typed, config: null }));
async function move(destination: string) {
  await game.explicit({ id: "navigation.move", args: { destination } });
  await game.explicit({ id: "time.continue", args: {} });
}
const wait = (hours: number) => game.explicit({ id: "time.wait", args: { seconds: String(hours * 3600) } });
try {
  await move("图书馆");
  await game.speak("早上好", ["管理员"]);
  await wait(8);
  await move("教室");
  await move("住处");
  const evening = await wait(3);
  if (evening.maintenance.gm?.failure) throw Error("gm_demo_dispatch_failed");
  console.log("原创校园 GM 离线演示，以下为开发者视角的事件。");
  for (const event of game.host.history()) {
    if (["encounter.met", "commission.received", "message.sent"].includes(event.type)) console.log(event.type, JSON.stringify(event.payload));
  }
  if (evening.maintenance.gm?.declined) console.log("角色选择今晚不发消息。");
} finally { await game.close(); }
