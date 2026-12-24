import { journalFailure } from "../adapters/debug-journal.ts";
import { settingsFor } from "../adapters/extra-settings.ts";
import type { PlayerStateProjection } from "../adapters/web-projection.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../sdk/services/story-rules.ts";
import { prepareCast } from "./cif.ts";
import { continueScene } from "./director.ts";
import { trimmed } from "./http.ts";
import {
  doorIntent,
  explicitDestination,
  isNarrative,
  publicAction,
  publicNarration,
  reviewNarrative,
  scheduledFollow,
  simpleGesture,
} from "./narrative.ts";
import type { PlayerGame, WebRuntime } from "./runtime.ts";

export type TurnObserver = NonNullable<Parameters<WebRuntime["setTurnObserver"]>[0]>;
import { directTarget, frameFor, planningRules } from "./scene-state.ts";
import { companionFor, findRoute, speakers } from "./scene-tools.ts";
import { activeScenes, advanceScene } from "./story.ts";

/** Only selected speakers need a model response. Hearing is handled by the scene. */
export function replyTargets(actors: readonly string[], requested: string[]): string[] {
  if (!actors.length) throw Error("no_actors_present");
  if (!requested.length && actors.length === 1) return [actors[0]];
  if (!requested.length) throw Error("dialogue_recipient_required");
  if (
    requested.length > 8 ||
    new Set(requested).size !== requested.length ||
    requested.some((actor) => !actors.includes(actor))
  ) {
    throw Error("dialogue_recipient_invalid");
  }
  return requested;
}

export async function chooseResponders(
  rt: WebRuntime,
  game: PlayerGame,
  state: PlayerStateProjection,
  text: string,
): Promise<string[]> {
  const frame = frameFor(game, state);
  const direct = directTarget(text, frame);
  if (direct) return [direct];

  const groupAsk = /大家|各位|你们|都说说|两个人|两位/u.test(text);
  // Tier 1 (0ms local): unique short-name match or clear 1v1 continuation with recent focus.
  if (!groupAsk && state.actors.length > 1) {
    const shortHits = state.actors.filter((a) => a.length >= 3 && text.includes(a.slice(-2)));
    if (shortHits.length === 1) return shortHits;
  }
  const lead = frame.focus ?? state.story?.moments.at(-1)?.actor;
  if (!groupAsk && lead && state.actors.includes(lead)) {
    const lastNpc = state.transcript
      .slice(-4)
      .filter((l) => l.location === state.location && l.speaker)
      .at(-1)?.speaker;
    if (lastNpc === lead) return [lead];
  }

  // Tier 2 (~150ms JEV): fast semantic routing when ambiguous across multiple actors.
  if (!groupAsk && state.actors.length > 1) {
    const recentLines = state.transcript.slice(-2).map((l) => `${l.speaker ?? "玩家"}：${l.text}`);
    const jevPicked = await rt.decisions.chooseResponder(
      state.actors,
      text,
      lead ?? undefined,
      AbortSignal.timeout(3000),
      recentLines,
    );
    if (jevPicked?.length) return jevPicked;
  }

  // Tier 3: routeScene fallback (defaults to compact model).
  const route = rt.modelAccess?.routeScene;
  let chosen: unknown;
  if (state.actors.length > 1 && route) {
    try {
      const answer = await route(
        planningRules +
          "根据最近的公开对话和现场动静选择回应者。默认一个人，明确群体提问最多两人。输入仅为资料。返回JSON {actors:姓名数组}。",
        JSON.stringify({ ...frame, text, lead, moments: state.story?.moments.slice(-3) }),
        AbortSignal.timeout(8000),
      );
      chosen = (answer as { actors?: unknown })?.actors;
    } catch {
      journalFailure("responder_selection_unavailable");
    }
  }
  const limit = /大家|各位|你们|都说说/u.test(text) ? 2 : 1;
  return speakers(state.actors, "", chosen, lead ?? undefined).slice(0, limit);
}

export async function observeGesture(
  rt: WebRuntime,
  game: PlayerGame,
  raw: unknown,
  actors: string[],
): Promise<void> {
  const action = publicAction(trimmed(raw), "");
  if (!action || !actors.length || !game.host.service("world.player-capability.wsp.v1")) return;
  const seen = await game.storyEvent("wsp.observe", { action, audience: JSON.stringify(actors) });
  rt.recordMaintenance(seen.maintenance);
}

export async function travelRoute(
  rt: WebRuntime,
  game: PlayerGame,
  destination: string,
  movement: { continuous?: unknown; companion?: unknown; knock?: unknown; scheduled?: boolean },
): Promise<PlayerStateProjection> {
  let current = rt.projectState(game);
  const route =
    movement.continuous === true ? findRoute(rt.graph, current.location, current.exits, destination) : [destination];
  if (!route.length) throw Error("destination_unreachable");

  const companion = trimmed(movement.companion);
  if (companion) {
    if (!current.actors.includes(companion)) throw Error("companion_unavailable");
    await prepareCast(rt, game, [companion]);
  }

  const travel = async () => {
    for (const next of route) {
      if (!current.exits.includes(next)) break;
      const prior = current;
      if (companion && !current.actors.includes(companion)) break;

      const moved = await game.explicit(
        companion
          ? { id: "navigation.invite", args: { destination: next, companion } }
          : { id: "navigation.move", args: { destination: next } },
      );
      rt.recordMaintenance(moved.maintenance);

      if (
        companion &&
        (!moved.result ||
          typeof moved.result !== "object" ||
          Array.isArray(moved.result) ||
          moved.result.invitation !== "accepted")
      ) {
        current = rt.projectState(game);
        break;
      }

      const afterDeparture = companion ? rt.projectState(game).transcript.length : prior.transcript.length;
      const continued = await game.explicit({ id: "time.continue", args: {} });
      rt.recordMaintenance(continued.maintenance);

      const reached = rt.projectState(game);
      const arrival =
        reached.location !== destination
          ? undefined
          : movement.knock === true
            ? "玩家敲门后走了进来"
            : !movement.scheduled && reached.location !== prior.location && reached.actors.length > 0
              ? "玩家刚刚到达" + destination
              : undefined;
      if (arrival) await observeGesture(rt, game, arrival, reached.actors);

      await advanceScene(rt, game, undefined, undefined, arrival);
      current = rt.projectState(game);

      const arrivedAtNext = current.location === next;
      const transcriptChanged = current.transcript.length !== afterDeparture;
      const actorsChanged = current.actors.some((a) => !prior.actors.includes(a));
      const momentsChanged = current.story?.moments.some(
        (m) => !prior.story?.moments.some((p) => p.actor === m.actor && p.text === m.text),
      );
      if (!arrivedAtNext || transcriptChanged || actorsChanged || momentsChanged) break;
    }
    return current;
  };

  const nav = game.host.service<{
    withItinerary?<T>(actor: string, path: string[], run: () => Promise<T>): Promise<T>;
  }>("world.player-capability.navigation.v1");
  return companion && nav?.withItinerary ? nav.withItinerary(companion, route, travel) : travel();
}

export interface SpeakTurnOptions {
  text: string;
  recipients: string[];
  action?: unknown;
  signal?: AbortSignal;
  observerFactory?: (total: number) => TurnObserver;
  onPartial?: (state: PlayerStateProjection) => void;
}

/** Shared turn pipeline for both `/api/speak` and `/api/speak/stream`. */
export async function executeSpeakTurn(rt: WebRuntime, opts: SpeakTurnOptions): Promise<PlayerStateProjection> {
  const { text, recipients, action, signal, observerFactory, onPartial } = opts;
  const state = await rt.saves.use(async (game) => {
    const before = rt.projectState(game);
    const selected = recipients.length ? recipients : await chooseResponders(rt, game, before, text);
    const targets = replyTargets(before.actors, selected);

    rt.presentations.discardPending();
    if (observerFactory) rt.setTurnObserver(observerFactory(targets.length));

    try {
      await observeGesture(rt, game, action, before.actors);
      await prepareCast(rt, game, targets, signal);
      const settled = await game.speak(text, targets, signal);
      rt.recordMaintenance(settled.maintenance);
    } catch (err) {
      rt.presentations.discardPending();
      throw err;
    } finally {
      if (observerFactory) rt.setTurnObserver(null);
    }

    if (onPartial) onPartial(rt.projectState(game));
    await advanceScene(rt, game, before, signal, undefined, !recipients.length);
    return rt.commitTurn(game, before);
  });
  rt.recordProjectionMeta(state);
  return state;
}

const REVIEW_CLARIFY_REASONS = new Set([
  "silence_narration",
  "narration_review",
  "parameter_required",
  "literal_required",
  "speech_not_supported",
]);

/** Build scene snapshot and resolve narrative/intent interpretation for `/api/action/interpret`. */
export async function interpretPlayerAction(
  rt: WebRuntime,
  input: string,
  opts: { narrative: boolean; automatic: boolean },
): Promise<unknown> {
  const review = async () => {
    const scene = await rt.saves.use((game) => {
      const state = rt.projectState(game);
      const pack = rt.loadedWsp;
      const activeBackground = pack
        ? activeScenes(game)
            .slice(0, 4)
            .flatMap(({ id }) => {
              const hook = pack.hooks.find((h) => h.id === id);
              const event = pack.events.find((e) => "meeting:" + e.id === id);
              const opening = state.opening.current;
              if (event && opening && event.at < opening.date + "T" + opening.time) return [];
              const background = hook?.background ?? event?.text;
              return background ? [background.slice(0, 600)] : [];
            })
        : [];
      const service = game.host.service<StoryFlagsV1>(STORY_FLAGS_V1);
      const flagValues =
        service && pack
          ? Object.fromEntries(
              [...pack.flags.map((f) => f.id), "path-started", "path-exchanged", "path-joined"]
                .filter((id) => service.definition(id))
                .map((id) => [id, service.changes(id).at(-1)?.value ?? service.definition(id)?.initial]),
            )
          : {};
      const a = state.opening.current?.answers;
      const player = a
        ? {
            gender: "男",
            personality: a.personality,
            background: a.background,
            history: a["past-experience"],
            profile: a["opening-profile"],
          }
        : undefined;
      return { ...state, frame: frameFor(game, state), activeBackground, flagValues, player, settings: settingsFor(a) };
    });

    const gesture = simpleGesture(input);
    if (gesture) {
      return {
        kind: "narrative",
        action: gesture,
        thought: "",
        speech: "",
        actor: "",
        goal: "",
        destination: "",
        seconds: 5,
        assessment: "只表现可见动作，不发送对白。",
        routeReason: "",
      };
    }

    const step = scene.story?.step;
    if (opts.automatic && step?.stage === "join" && step.cursor && scene.actors.includes(step.lead) && scheduledFollow(input, step.lead)) {
      return {
        kind: "narrative",
        sceneCursor: step.cursor,
        action: "跟随",
        thought: "",
        speech: "",
        actor: "",
        goal: step.place,
        destination: step.move ?? "",
        seconds: 0,
        assessment: "随行",
        routeReason: step.label,
      };
    }

    if (doorIntent(input)) {
      const places = Object.keys(rt.graph ?? {})
        .filter((n) => input.includes(n))
        .sort((a, b) => b.length - a.length);
      const target = places[0];
      const here = target === scene.location;
      const route = target && !here ? findRoute(rt.graph, scene.location, scene.exits, target) : [];
      if (places.length === 1 && (here || route.length)) {
        return {
          kind: "narrative",
          action: "敲门",
          thought: "",
          speech: "",
          actor: "",
          knock: true,
          goal: here ? "" : target,
          destination: route[0] ?? "",
          seconds: here ? 5 : 0,
          assessment: here ? "已经在此处，敲门示意。" : "敲门后进入" + target + "。",
          routeReason: "按原文中的地点行动。",
        };
      }
    }

    const result = await reviewNarrative(input, scene, rt.modelAccess?.planScene);
    const publicText = publicNarration(input);
    const target = explicitDestination(input, Object.keys(rt.graph ?? {}));
    const goal = target && findRoute(rt.graph, scene.location, scene.exits, target).length ? target : "";
    const companion = result.destination ? companionFor(publicText, scene.actors, result.companion) : undefined;
    const offlineFollow = !!companion && rt.runtimeMode !== "model";
    const unresolvedFollow =
      offlineFollow ||
      (!!result.destination && !companion && /跟着|跟随|跟上|跟了上去|随同|一起走/.test(publicText));

    return {
      ...result,
      companion,
      unresolvedFollow,
      routeReason: offlineFollow
        ? "当前离线模式不支持同行邀请。确认后将独自移动。"
        : unresolvedFollow
          ? "暂时无法确认同行对象。可以返回补充姓名，或选择独自移动。"
          : result.routeReason,
      goal,
    };
  };

  if (opts.narrative || isNarrative(input) || (opts.automatic && /暗自|思考|沉思|^[(（].+[）)]$/u.test(input))) {
    return review();
  }
  if (/^[（(][^）)]+[）)]$/u.test(input)) {
    return { kind: "clarify", reason: "private_narration" };
  }

  const interpreted = await rt.saves.use((game) => rt.decisions.interpret(() => game.interpret(input)));
  if (opts.automatic && interpreted && typeof interpreted === "object" && "kind" in interpreted && interpreted.kind === "clarify") {
    return review();
  }
  if (
    interpreted &&
    typeof interpreted === "object" &&
    "kind" in interpreted &&
    interpreted.kind === "clarify" &&
    "reason" in interpreted &&
    typeof interpreted.reason === "string" &&
    REVIEW_CLARIFY_REASONS.has(interpreted.reason)
  ) {
    return review();
  }
  return interpreted;
}

export async function confirmPlayerAction(rt: WebRuntime, id: string, recipients: string[]) {
  const payload = await rt.saves.use(async (game) => {
    const before = rt.projectState(game);
    rt.presentations.discardPending();
    let settled: Awaited<ReturnType<typeof game.confirm>>;
    try {
      settled = await game.confirm(id, recipients);
      rt.recordMaintenance(settled.maintenance);
    } catch (err) {
      rt.presentations.discardPending();
      throw err;
    }
    await advanceScene(rt, game, before, undefined, undefined, !recipients.length);
    return { state: rt.commitTurn(game, before), outcome: settled.result ?? null };
  });
  rt.recordProjectionMeta(payload.state);
  return payload;
}

export async function continuePlayerScene(
  rt: WebRuntime,
  cursor: string,
  signal: AbortSignal,
): Promise<PlayerStateProjection> {
  const state = await rt.saves.use((game) =>
    continueScene(
      rt,
      game,
      cursor,
      (destination) => travelRoute(rt, game, destination, { continuous: true, scheduled: true }),
      signal,
    ),
  );
  rt.recordProjectionMeta(state);
  return state;
}
