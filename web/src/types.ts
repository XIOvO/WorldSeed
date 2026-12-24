export type {
  KeyPatch,
  KeyStatus,
  LlmModelConfig,
  LlmProviderConfig,
  ModelTaskName,
  PromptDirective,
  PromptLayoutConfig,
  PromptPresetsView,
  SavedPromptPreset,
  WebModelsConfig,
  WebModelsPublicView,
} from "../../src/adapters/web-contracts.ts";
export type {
  ActorCue,
  CommissionView,
  MaintenanceSummary,
  MouthSpec,
  OpeningDateNode,
  ResolvedActorSprite,
  StageActorView,
  StagePresentationPart as PresentationPart,
  TodayScheduleView,
  TranscriptLine,
} from "../../src/adapters/web-projection-types.ts";

import type { PromptPresetsView } from "../../src/adapters/web-contracts.ts";
import type {
  CommissionView,
  MaintenanceSummary,
  OpeningDateNode,
  StageActorView,
  TodayScheduleView,
  TranscriptLine,
} from "../../src/adapters/web-projection-types.ts";

export interface ActorBond {
  actor: string;
  score: number;
  stage: "stranger" | "acquaintance" | "friendly" | "close" | "crush" | "lover";
  stageLabel: string;
  addressAs: string;
  impression: string;
  boundary: string;
  interactions: number;
  lastDate: string | null;
}

export interface OpeningField {
  id: string;
  label: string;
  kind: "text" | "choice";
  maxLength?: number;
  options?: { id: string; label: string }[];
  visibleWhen?: Record<string, string>;
}

export interface OpeningForm {
  title: string;
  fields: OpeningField[];
}

export interface ClockView {
  second: number;
  day: number;
  date: string;
  time: string;
  weekday: number;
}

export interface InventoryItemView {
  id: string;
  name: string;
  template: string;
  traits: Record<string, string | number | boolean>;
  owner: string | null;
  at: { kind: "place" | "actor" | "container"; id: string };
  holder: string | null;
  quantity: number;
  container: boolean;
  consumable: boolean;
  portable: boolean;
}

export interface InventoryView {
  location: string;
  carried: InventoryItemView[];
  nearby: InventoryItemView[];
  offers: InventoryItemView[];
  lent: InventoryItemView[];
}

export interface PlayerStateProjection {
  story?: {
    choices: { label: string; value: string }[];
    resolved: { title: string; summary: string; at: string }[];
    moments: { actor: string; text: string }[];
    step?: {
      label: string;
      stage: string;
      partner: string;
      cursor?: string;
      choice?: { token: string; label: string };
      lead: string;
      place: string;
      move?: string;
      wait?: number;
    };
    changedFlags: number;
  };
  homeRoute?: string[];
  worldId: string;
  save: { number: number; label: string } | null;
  opening: {
    required: boolean;
    form: OpeningForm | null;
    current: { answers: Record<string, string>; location: string; date: string; time: string } | null;
    dateNodes?: OpeningDateNode[];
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

export interface ActionPreview {
  id: string;
  action: { id: string; args: Record<string, string> };
  speech: string | null;
  input: string;
}

export interface NarrativePreview {
  knock?:boolean;
  sceneCursor?:string;
  kind:"narrative";
  goal?:string;
  companion?:string;
  unresolvedFollow?:boolean;
  action:string;
  thought:string;
  speech:string;
  actor:string;
  assessment:string;
  routeReason:string;
  destination:string;
  seconds:number;
}
export type ActionInterpretationResult =
  | NarrativePreview
  | { kind: "dialogue"; speech: string; recipients?:string[] }
  | { kind: "confirmation"; preview: ActionPreview }
  | { kind: "clarify"; reason: string }
  | { kind: "unavailable"; reason: string };

export interface ExtraSetting {
  text: string;
  kind: "fact" | "wish";
  knownBy: string[];
}

export interface StartReview {
  settings?: ExtraSetting[];
  cast?: string[];
  conflicts?: string[];
  opportunity?: { label: string; guidance: string };
  participate?: boolean;
  reason?: string;
  warning?: string;
  options?: { locations: string[]; items: string[]; actors: { name: string; location: string }[] };
  identity: string;
  routine: string;
  home: string;
  item: string;
  relationships: { actor: string; relation: string; shared: string; impression: string; contact: boolean; evidence: string }[];
  save: number;
  mode: "model" | "offline";
  date: string;
  time: string;
  location: string;
  profile: string;
  scene: string;
}

export interface RuntimeInfo {
  sceneReferences?:boolean;
  decisions?:{intent:boolean;plot:boolean;recall:boolean;warning?:string;usage?:{maxCalls:number;remainingNanoUsd:number;blocked:string|null;total:{dispatched:number;succeeded:number}}};
  worldId: string;
  mode: "offline-rule" | "offline-hybrid" | "model";
  protocol: "rule" | "hybrid" | "json";
  characterModel: { provider: string; model: string; preset: string } | null;
  capabilities: {
    sseSpeak: boolean;
    cancelTurn: boolean;
    catchUp: boolean;
    hybridPresentation: boolean;
    debugPanel?: boolean;
    phone: boolean;
    social: boolean;
  };
}



export interface ExpressionMeta {
  emotion: string;
  label_zh: string;
  visual_cue?: string;
}

export interface CharacterIndex {
  id: string;
  name_zh: string;
  poseLabels: Record<string, string>;
  outfits: Record<string, { label_zh: string; poses: Record<string, string[]> }>;
  expressions: Record<string, ExpressionMeta>;
  lipSyncKeys: string[];
}

export interface AssetsIndex {
  available: boolean;
  hasExtracted?: boolean;
  illustrations?: string[];
  hasLipSync: boolean;
  characters: Record<string, CharacterIndex>;
  bgm: { id: string; url: string }[];
}

export interface SaveEntryMeta {
  location: string;
  timeOfDay: "day" | "sunset" | "night";
  date: string;
  time: string;
  openingRequired: boolean;
  protagonistName: string | null;
  relationLabel: string | null;
  excerpt: string | null;
  updatedAt: string;
}

export interface SaveEntryView {
  number: number;
  kind: "branch" | "checkpoint";
  label: string;
  saveId: string;
  parent: number | null;
  createdAt: string;
  isCurrent: boolean;
  meta: SaveEntryMeta | null;
}

export interface WorldlineSummary {
  saveId: string;
  protagonistName: string | null;
  relationLabel: string | null;
  openingRequired: boolean;
  latestAt: string;
  branchCount: number;
  checkpointCount: number;
  isCurrent: boolean;
  entries: SaveEntryView[];
}

export interface SavesOverview {
  currentNumber: number | null;
  worldlines: WorldlineSummary[];
}

export interface PhoneMessageView {
  stickerLabel?: string;
  id: number;
  thread: number;
  actor: string | null;
  text: string;
  date: string;
  time: string;
  audience: string[];
}

export interface PhoneConversationView {
  id: number;
  title: string;
  members: string[];
  unread: number;
  latest: PhoneMessageView | null;
}

export interface PhoneAppointmentView {
  id: number;
  date: string;
  time: string;
  title: string;
  messageId: number | null;
  dismissed: boolean;
}

export interface PhoneCalendarView {
  date: string;
  label: string;
  activities: { id: string; date: string; time: string; title: string; public?: boolean }[];
  personal: PhoneAppointmentView[];
}

export type SocialAction =
  | {kind:"publish"; text:string; audience:string[]|null; image:string|null}
  | {kind:"comment"; post:number; text:string}
  | {kind:"like"; post:number; liked:boolean};
type FeedNote = {actor:string|null; date:string; time:string; text:string};
export type FeedPost = FeedNote & {id:number; image:string|null; audience:string[]; likes:(string|null)[]; comments:FeedNote[]};
export interface PhoneStateView {
  timeline?: FeedPost[] | null;
  available: boolean;
  locked: boolean;
  contacts: { actor: string; name: string; thread: number }[];
  availableActors: string[];
  inbox: PhoneConversationView[];
  histories: Record<number, PhoneMessageView[]>;
  calendar: PhoneCalendarView | null;
  reminders: PhoneAppointmentView[];
  unreadTotal: number;
}

export interface ModelTestResult {
  ok: boolean;
  kind: "llm" | "decision" | "embedding";
  latencyMs: number;
  detail: string;
  actualDimensions?: number;
  error?: string;
}

export interface PromptPresetsResponse extends PromptPresetsView {
  appliedLive?: boolean;
}
