import type { PlayerGame, WebRuntime } from "./runtime.ts";
import { NPC_NAVIGATION_V1, type NpcNavigationV1 } from "../sdk/services/schedule.ts";
import { advanceScene } from "./story.ts";
import { findRoute } from "./scene-tools.ts";

type Travel = (destination: string) => Promise<ReturnType<WebRuntime["projectState"]>>;

// Travel requires a separate player action. Silence never enters this path.
export async function continueScene(
  rt: WebRuntime,
  game: PlayerGame,
  cursor: string,
  travel: Travel,
  cancel: AbortSignal,
) {
  const state = rt.projectState(game);
  const step = state.story?.step;
  if (!cursor || !step || step.cursor !== cursor || !state.clock) return state;
  cancel.throwIfAborted();
  if (step.stage !== "start" && step.stage !== "join") return state;
  // Leave at the same time as the scheduled cast. The schedule still owns their positions.
  const route = findRoute(rt.graph, state.location, state.exits, step.place);
  const nav = game.host.service<NpcNavigationV1>(NPC_NAVIGATION_V1);
  if (step.move && (!nav || !route.length)) return state;
  const duration = route.reduce(
    (sum, to, i) => sum + nav!.duration(i ? route[i - 1] : state.location, to),
    0,
  );
  const now = Date.parse(state.clock.date + "T" + state.clock.time + "Z");
  const seconds = (Date.parse(step.at + "Z") - now) / 1000 - duration;
  if (seconds > 0 && seconds <= 86400) {
    const waited = await game.explicit({ id: "time.wait", args: { seconds: String(seconds) } });
    rt.recordMaintenance(waited.maintenance);
    const after = rt.projectState(game);
    if (
      !route.length ||
      after.location !== state.location ||
      after.transcript.length !== state.transcript.length ||
      after.story?.step?.event !== step.event ||
      after.story.moments.some(
        (m) => !state.story?.moments.some((p) => p.text === m.text && p.actor === m.actor),
      )
    ) {
      await advanceScene(rt, game, undefined, cancel);
      return rt.projectState(game);
    }
  }
  cancel.throwIfAborted();
  if (route.length) return travel(step.place);
  await advanceScene(rt, game, undefined, cancel);
  return rt.projectState(game);
}
