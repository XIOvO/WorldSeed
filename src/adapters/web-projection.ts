import { WORLD_CALENDAR_V1, type WorldCalendarV1 } from "../sdk/services/calendar.ts";
import { BOND_V1, type ActorBond, type BondV1 } from "../sdk/services/bond.ts";
import { COMMISSION_BOARD_V1, type CommissionBoardV1 } from "../sdk/services/commission.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../sdk/services/dialogue.ts";
import { INVENTORY_V1, type InventoryV1, type InventoryView } from "../sdk/services/inventory.ts";
import { DIALOGUE_TRANSCRIPT_V1, type DialogueTranscriptV1 } from "../sdk/services/dialogue-transcript.ts";
import { LOCATION_V1, type LocationV1 } from "../sdk/services/location.ts";
import { WORLD_CLOCK_V1, type ClockView, type WorldClockV1 } from "../sdk/services/world-clock.ts";
import type { AssetPack } from "./asset-pack.ts";
import type { openPlayerWorld } from "./player-world.ts";
import type { LinePresentation } from "./stage-presentation.ts";
import type {
  ActorCue,
  CommissionView,
  MaintenanceSummary,
  OpeningDateNode,
  StageActorView,
  TodayScheduleView,
  TranscriptLine,
} from "./web-projection-types.ts";

export type {
  ActorCue,
  CommissionView,
  MaintenanceSummary,
  OpeningDateNode,
  StageActorView,
  TodayScheduleView,
  TranscriptLine,
};

export type PlayerWorld = Awaited<ReturnType<typeof openPlayerWorld>>;

export interface PlayerStateProjection {
  story?: {
    choices: { label:string; value:string }[];
    resolved: { title:string; summary:string; at:string }[];
    moments:{actor:string;text:string}[];
    step?:import("../web/participation.ts").Step;
    changedFlags:number;
  };
  homeRoute?:string[];
  worldId: string;
  save: { number: number; label: string } | null;
  opening: {
    required: boolean;
    form: ReturnType<NonNullable<PlayerWorld["opening"]>["form"]> | null;
    current: ReturnType<NonNullable<PlayerWorld["opening"]>["current"]>;
    dateNodes?: readonly OpeningDateNode[];
  };
  clock: ClockView | null;
  timeOfDay: "day" | "sunset" | "night";
  location: string;
  exits: string[];
  actors: string[];
  transcript: TranscriptLine[];
  stage: {
    backgroundUrl: string | null;
    actors: StageActorView[];
  };
  today?: TodayScheduleView | null;
  commission?: CommissionView | null;
  inventory?: InventoryView | null;
  bonds?: ActorBond[];
  maintenance?: MaintenanceSummary;
}

function classifyTimeOfDay(clock: ClockView | null): "day" | "sunset" | "night" {
  if (!clock) return "day";
  const hour = Math.floor((clock.second % 86400) / 3600);
  if (hour >= 19 || hour < 5) return "night";
  if (hour >= 16 || hour < 7) return "sunset";
  return "day";
}

export function summarizeMaintenance(raw: unknown): MaintenanceSummary | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const m = raw as {
    pending?: unknown;
    memory?: { processed?: unknown; recorded?: unknown };
    cognition?: { processed?: unknown; revised?: unknown };
    errors?: unknown;
  };
  const errors = Array.isArray(m.errors)
    ? m.errors.map(e => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e))).slice(0, 8)
    : [];
  return {
    pending: Boolean(m.pending),
    memoryProcessed: typeof m.memory?.processed === "number" ? m.memory.processed : 0,
    memoryRecorded: typeof m.memory?.recorded === "number" ? m.memory.recorded : 0,
    cognitionProcessed: typeof m.cognition?.processed === "number" ? m.cognition.processed : 0,
    cognitionRevised: typeof m.cognition?.revised === "number" ? m.cognition.revised : 0,
    errors,
  };
}

function shiftIsoDate(baseIso: string, dayOffset: number): { date: string; weekday: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(baseIso)) return null;
  const ms = Date.parse(`${baseIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + dayOffset * 86_400_000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return { date: `${yyyy}-${mm}-${dd}`, weekday: d.getUTCDay() };
}

/**
 * Projects strictly player-visible state from public SDK services.
 * Never reads raw host history, private evidence, memory, or CIF cognition stores.
 */
export function buildPlayerProjection(
  worldId: string,
  game: PlayerWorld,
  assets: AssetPack,
  save: { number: number; label: string } | null,
  cueOverrides?: ReadonlyMap<string, ActorCue>,
  presentations?: ReadonlyMap<number, LinePresentation>,
  autoCues?: ReadonlyMap<string, ActorCue>,
  maintenance?: MaintenanceSummary,
  openingDateNodes?: readonly OpeningDateNode[],
  spriteAlias?: (actorId: string, answers?: Readonly<Record<string, string>>) => string,
): PlayerStateProjection {
  const opening = game.opening;
  const openingCurrent = opening ? opening.current() : null;
  const openingRequired = Boolean(opening && !openingCurrent);
  const openingForm = opening && openingRequired ? opening.form() : null;

  const locService = game.host.service<LocationV1>(LOCATION_V1);
  const locView = locService ? locService.view() : { location: "", exits: [] };

  const clockService = game.host.service<WorldClockV1>(WORLD_CLOCK_V1);
  const rawClock = clockService ? clockService.view() : null;
  const chosenStartDate = openingCurrent?.answers?.["start-date"];
  const shifted =
    rawClock && chosenStartDate && chosenStartDate !== rawClock.date
      ? shiftIsoDate(chosenStartDate, Math.max(0, rawClock.day - 1))
      : null;
  const clock: ClockView | null = rawClock
    ? shifted
      ? { ...rawClock, date: shifted.date, weekday: shifted.weekday }
      : rawClock
    : null;
  const timeOfDay = classifyTimeOfDay(clock);

  const dialogueService = game.host.service<DialogueV1>(DIALOGUE_V1);
  const actors = openingRequired ? [] : dialogueService ? dialogueService.available() : [];

  const transcriptService = game.host.service<DialogueTranscriptV1>(DIALOGUE_TRANSCRIPT_V1);
  let transcript: TranscriptLine[] = [];
  if (!openingRequired && transcriptService) {
    transcript = transcriptService.utterances().map((u, index) => {
      const pres = presentations?.get(index);
      return {
        index,
        speaker: u.speaker,
        text: u.text,
        location: u.location,
        ...(pres?.parts && pres.parts.length > 0 ? { parts: pres.parts } : {}),
        ...(pres?.emotion ? { emotion: pres.emotion } : {}),
        ...(pres?.subtitle ? { subtitle: pres.subtitle } : {}),
      };
    });
  } else if (!openingRequired && dialogueService) {
    let idx = 0;
    for (const item of dialogueService.history()) {
      transcript.push({ index: idx++, speaker: null, text: item.player, location: locView.location });
      const replyIdx = idx++;
      const pres = presentations?.get(replyIdx);
      transcript.push({
        index: replyIdx,
        speaker: item.character,
        text: item.reply,
        location: locView.location,
        ...(pres?.parts && pres.parts.length > 0 ? { parts: pres.parts } : {}),
        ...(pres?.emotion ? { emotion: pres.emotion } : {}),
        ...(pres?.subtitle ? { subtitle: pres.subtitle } : {}),
      });
    }
  }

  const calendarService = game.host.service<WorldCalendarV1>(WORLD_CALENDAR_V1);
  const rawToday =
    !openingRequired && calendarService
      ? clock
        ? calendarService.on(clock.date)
        : calendarService.today()
      : null;
  const today: TodayScheduleView | null = rawToday
    ? {
        date: rawToday.date,
        label: rawToday.label,
        activities: rawToday.activities.map(a => ({ id: a.id, time: a.time, title: a.title })),
      }
    : null;

  const commissionService = game.host.service<CommissionBoardV1>(COMMISSION_BOARD_V1);
  const commission: CommissionView | null = !openingRequired && commissionService ? commissionService.known() : null;

  const inventoryService = game.host.service<InventoryV1>(INVENTORY_V1);
  const inventoryView: InventoryView | null = !openingRequired && inventoryService ? inventoryService.view() : null;
  const bondService = game.host.service<BondV1>(BOND_V1);
  const bonds = !openingRequired && bondService ? bondService.list() : undefined;

  const stageActors: StageActorView[] = actors.map(actorId => {
    const autoCue = autoCues?.get(actorId);
    const manualCue = cueOverrides?.get(actorId);
    const cue: ActorCue = {
      actorId,
      ...(autoCue ? { emotion: autoCue.emotion, pose: autoCue.pose, outfit: autoCue.outfit } : { emotion: "neutral" }),
      ...(manualCue ?? {}),
    };
    const spriteTarget = spriteAlias ? spriteAlias(actorId, openingCurrent?.answers) : actorId;
    return {
      actorId,
      cue,
      sprite: assets.resolveActorSprite(spriteTarget, cue),
    };
  });

  return {
    worldId,
    save,
    opening: {
      required: openingRequired,
      form: openingForm,
      current: openingCurrent,
      ...(openingDateNodes && openingDateNodes.length > 0 ? { dateNodes: openingDateNodes } : {}),
    },
    clock,
    timeOfDay,
    location: locView.location,
    exits: locView.exits,
    actors,
    transcript,
    stage: {
      backgroundUrl: locView.location ? assets.resolveBackgroundUrl(locView.location, timeOfDay) : null,
      actors: stageActors,
    },
    ...(today ? { today } : {}),
    ...(commission ? { commission } : {}),
    ...(inventoryView ? { inventory: inventoryView } : {}),
    ...(bonds ? { bonds } : {}),
    ...(maintenance ? { maintenance } : {}),
  };
}
