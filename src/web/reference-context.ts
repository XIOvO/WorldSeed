import { settingsFor } from "../adapters/extra-settings.ts";
import type { webDecisions } from "../adapters/web-decisions.ts";
import type { openWebModelsStore } from "../adapters/web-models.ts";
import { BOND_V1, type BondV1 } from "../sdk/services/bond.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../sdk/services/dialogue.ts";
import { DAILY_MEMORY_V3, type EventDailyMemory } from "../sdk/services/event-consumers.ts";
import { LOCATION_V1, type LocationV1 } from "../sdk/services/location.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1 } from "../sdk/services/story-rules.ts";
import type { Pack as WspPack } from "../worlds/wsp/format.ts";
import { liveKnowledge } from "../worlds/wsp/live-knowledge.ts";
import type { PlayerGame } from "./runtime.ts";
import { frameFor } from "./scene-state.ts";
import { sceneSource, witnesses } from "./scene-tools.ts";
import type { WebWorld } from "./world.ts";

export interface ReferenceContextDeps {
  world: WebWorld;
  loadedWsp: WspPack | null;
  dataDir: string;
  baseProfileId: string;
  sceneReferences: { enabled: boolean };
  decisions: Awaited<ReturnType<typeof webDecisions>>;
  modelsStore: ReturnType<typeof openWebModelsStore>;
  current: () => PlayerGame | undefined;
}

export function createCharacterReferenceBuilder(deps: ReferenceContextDeps) {
  const { world, loadedWsp, dataDir, baseProfileId, sceneReferences, decisions, modelsStore, current } = deps;

  return async (
    actor: string,
    at: string,
    query: string,
    signal: AbortSignal,
    outcome: (hookId: string) => unknown,
    active: (hookId: string) => boolean,
    visible: unknown,
  ): Promise<string> => {
    const opening = current?.()?.opening?.current();
    const settings = settingsFor(opening?.answers, actor);
    if (!loadedWsp) return settings ? JSON.stringify({ settings }) : "";

    const id = loadedWsp.characters.find((c) => c.name === actor)?.id;
    if (!id) return settings ? JSON.stringify({ settings }) : "";

    const game = current?.();
    const frame = game
      ? frameFor(
          game,
          {
            location: game.host.service<LocationV1>(LOCATION_V1)?.current() ?? "",
            actors: game.host.service<DialogueV1>(DIALOGUE_V1)?.available() ?? [],
            clock: null,
          },
          actor,
        )
      : undefined;

    const baseline = opening ? opening.date + "T" + opening.time : at;
    const profile = world.actorReference?.(loadedWsp, id, baseline, query);

    const memory = decisions.recall ? game?.host.service<EventDailyMemory>(DAILY_MEMORY_V3) : undefined;
    const consolidated = memory?.actors().includes(actor)
      ? memory
          .read(actor)
          .filter((d) => d.actorId === actor)
          .slice(-5)
          .flatMap((day) => day.entries.map((e) => ({ text: e.content.slice(0, 300) })))
          .slice(-8)
          .reverse()
      : [];

    const past = consolidated.length
      ? consolidated
      : game && decisions.recall
        ? game.host
            .historySince(Math.max(0, game.host.latestSequence() - 600))
            .filter((event) => event.type === "talk.spoke")
            .flatMap((event) => {
              const line = event.payload as { character: string; player: string; reply: string; audience?: string[] };
              if (line.character !== actor || !line.audience?.includes(actor)) return [];
              return [{ text: (line.player + " / " + line.reply).slice(0, 300) }];
            })
            .slice(0, -4)
            .reverse()
            .slice(0, 8)
        : [];

    const actions = game ? witnesses(game.host.historySince(Math.max(0, game.host.latestSequence() - 600)), actor) : [];
    const ranked = await decisions.rank(query, [...actions.slice(0, 1), ...past, ...actions.slice(1)], signal);
    const memories = ranked.slice(0, 3);

    const lore = await liveKnowledge(loadedWsp, at, query, modelsStore.createEmbeddingService(), signal, id);
    lore.hits = await decisions.rank(query, lore.hits, signal);

    const history = loadedWsp.hooks
      .filter((h) => h.participants.includes(id))
      .map((h) => outcome(h.id))
      .filter(Boolean)
      .slice(-6);

    const today = at.slice(0, 10);
    const visibleList =
      (visible as {
        id: string;
        intro?: { actor: string; text: string; order?: number; finished?: boolean; recent?: { actor: string; text: string }[] };
      }[] | undefined) ?? [];

    const visibleScenes = visibleList.filter(
      (s) =>
        loadedWsp.hooks.some((h) => h.id === s.id && h.participants.includes(id)) ||
        loadedWsp.events.some((e) => "meeting:" + e.id === s.id && e.participants.includes(id)),
    );
    const moments = visibleScenes.flatMap((s) =>
      s.intro ? [{ actor: s.intro.actor, text: s.intro.text }, ...(s.intro.recent ?? [])] : [],
    );

    const sceneSlices = sceneReferences.enabled
      ? visibleScenes
          .filter((s) => !s.intro?.finished)
          .slice(0, 2)
          .flatMap((s) => {
            const eventId = s.id.startsWith("meeting:") ? s.id.slice(8) : s.id;
            const hit = sceneSource(dataDir, baseProfileId, eventId, true, s.intro?.order ?? 1);
            return hit ? [hit.content.slice(0, 1400)] : [];
          })
      : [];

    const scenes = loadedWsp.hooks
      .filter((h) => h.participants.includes(id) && active(h.id))
      .map((h) => ({
        situation: h.background,
        ...(h.requester === id ? { privateMotivation: h.motivation } : {}),
      }));

    const arc = world.openingArc;
    const first = arc && loadedWsp.events.find((e) => e.id === arc.first);
    const attribution =
      first?.at?.startsWith(today) && first.participants.includes(id) ? arc?.attribution : undefined;

    const flags = game?.host.service<StoryFlagsV1>(STORY_FLAGS_V1);
    const witnessed =
      arc &&
      opening?.answers["opening-arc"] === arc.first &&
      loadedWsp.events.some((e) => e.id === arc.next && e.participants.includes(id));
    const shared =
      witnessed && flags?.definition("path-joined") && flags.changes("path-joined").at(-1)?.value === true
        ? arc.result.replace(/^你/, "玩家")
        : undefined;
    const declined =
      flags?.definition("path-declined") && flags.changes("path-declined").at(-1)?.value === true;
    const openingCue =
      arc &&
      !declined &&
      first?.at?.startsWith(today) &&
      opening?.answers["opening-arc"] === arc.first &&
      id === arc.lead &&
      visibleList.some((s) => s.id === "meeting:" + arc.first) &&
      flags?.changes("path-exchanged").at(-1)?.value !== true
        ? arc.firstPrompt
        : undefined;

    const bond = game?.host.service<BondV1>(BOND_V1)?.forPrompt(actor) || undefined;
    const playerGender = "男";
    const playerAppearance = opening?.answers?.appearance?.trim();

    return JSON.stringify({
      at,
      playerGender,
      ...(playerAppearance && playerAppearance !== "未填写" ? { playerAppearance } : {}),
      attribution,
      focus: frame?.focus,
      pending: frame?.pending,
      openingCue,
      settings,
      bond,
      profile,
      lore,
      history,
      memories,
      scenes,
      moments,
      ...(sceneSlices.length ? { sceneSlices } : {}),
      shared,
      note: "自主发言时cue是现场资料，不是台词。sceneSlices是当前场景的原作小说片段参考（用于对齐人物语气、吐槽节奏与行为逻辑，不可直接照搬或提前剧透未发生结果）。玩家固定为男性，称呼与人称须严格使用男性称谓。原作及语料不能代替存档事实，不得宣布未经确认的加入、承诺或关系。",
    });
  };
}
