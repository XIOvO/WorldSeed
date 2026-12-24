import type { PlayerStateProjection } from "../adapters/web-projection.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../sdk/services/story-rules.ts";
import { UNIFIED_STORY_V1, type UnifiedStoryV1 } from "../sdk/services/unified-story.ts";
import type { Pack as WspPack } from "../worlds/wsp/format.ts";
import { stepFor } from "./participation.ts";
import type { PlayerGame } from "./runtime.ts";
import { activeScenes, storyChoices } from "./story.ts";
import type { WebWorld } from "./world.ts";

export function findHomeRoute(
  startLocation: string,
  exits: string[],
  home: string,
  graph: Record<string, string[]>,
): string[] | undefined {
  if (!home || !Object.hasOwn(graph, home)) return undefined;
  const pending = [[startLocation]];
  const seen = new Set([startLocation]);
  for (const route of pending) {
    const at = route[route.length - 1];
    if (at === home) return route;
    for (const next of route.length === 1 ? exits : (graph[at] ?? [])) {
      if (!seen.has(next)) {
        seen.add(next);
        pending.push([...route, next]);
      }
    }
  }
  return undefined;
}

export function enrichProjectionState(
  view: PlayerStateProjection,
  game: PlayerGame,
  opts: {
    world: WebWorld;
    loadedWsp: WspPack | null;
    graph?: Record<string, string[]>;
    debug?: boolean;
  },
): PlayerStateProjection {
  const { world, loadedWsp, graph, debug } = opts;

  const stored = view.opening.current?.answers["opening-life"];
  if (stored && graph) {
    const { home } = JSON.parse(stored) as { home?: string };
    if (home) {
      const route = findHomeRoute(view.location, view.exits, home, graph);
      if (route) view.homeRoute = route;
    }
  }

  if (!loadedWsp || view.opening.required) return view;

  const story = game.host.service<UnifiedStoryV1>(UNIFIED_STORY_V1);
  const flags = game.host.service<StoryFlagsV1>(STORY_FLAGS_V1);
  if (!story || !flags) return view;

  const moments = activeScenes(game).flatMap((s) =>
    s.intro ? [{ actor: s.intro.actor, text: s.intro.text }, ...(s.intro.recent ?? [])] : [],
  );
  const resolved = loadedWsp.hooks
    .flatMap((h) => {
      const result = story.status(h.id)?.outcome;
      return result && result.key !== "deadline-expired"
        ? [{ title: String(h.title), summary: result.summary, at: result.resolvedAt }]
        : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at));

  const step = stepFor(loadedWsp, world.openingArc, flags, view, graph);
  if (
    step?.stage === "join" &&
    view.location === step.place &&
    activeScenes(game).some((s) => s.id === "meeting:" + step.event && s.intro?.stage === "join" && !s.intro.answer)
  ) {
    step.choice = {
      token: [view.save?.number, game.host.latestSequence(), step.event].join("/"),
      label: world.openingArc?.acceptLabel ?? "接受邀请",
    };
  }

  if (step && step.stage !== "joined") {
    if (step.stage === "talk") step.label = step.place + " · 交谈中";
    if (step.stage === "start") step.label = step.lead + "请你和" + step.partner + "去" + step.place;
    if (step.stage === "join") step.label = step.lead + "提议前往" + step.place;
    if (step.stage !== "talk" && (step.move || step.wait)) {
      step.cursor = [view.save?.number, game.host.latestSequence(), step.stage, view.location].join("/");
    }
  }

  const greeting = world.openingArc?.earlyGreeting;
  if (greeting && step?.stage === "start" && step.wait && !moments.length && view.actors.includes(step.lead)) {
    const last = game.host
      .historySince(Math.max(0, game.host.latestSequence() - 20))
      .reverse()
      .find((e) => ["wsp.observed", "talk.spoke", "move.arrived"].includes(e.type));
    const p = last?.payload as { action?: string; audience?: string[]; location?: string; at?: string } | undefined;
    if (
      last?.type === "wsp.observed" &&
      p?.location === view.location &&
      p.audience?.includes(step.lead) &&
      (p.action === "玩家敲门后走了进来" || p.action === "敲门")
    ) {
      moments.push({ actor: step.lead, text: greeting });
    }
  }

  view.story = {
    step,
    moments,
    choices: debug ? storyChoices(game) : [],
    resolved,
    changedFlags: [
      ...loadedWsp.flags.map((f) => f.id),
      ...(flags.definition("path-started") ? ["path-started", "path-exchanged", "path-joined", "path-declined"] : []),
    ].filter((id) => flags.changes(id).length > 0).length,
  };

  return view;
}
