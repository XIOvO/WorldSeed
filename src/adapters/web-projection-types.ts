/**
 * Shared projection DTO contracts between the backend web adapter and the frontend UI.
 * Keep this file pure-type (no Node/runtime imports) so both backend and Vite/React can import it safely.
 */

export interface MouthSpec {
  x: number;
  y: number;
  frames: string[];
  intervalMs: number;
}

export interface ResolvedActorSprite {
  charId: string;
  outfit: string;
  pose: string;
  exprId: string;
  emotion: string;
  labelZh: string;
  baseUrl: string;
  width?: number;
  height?: number;
  mouth?: MouthSpec;
}

export interface ActorCue {
  actorId: string;
  emotion?: string;
  pose?: string;
  outfit?: string;
  exprId?: string;
}

export interface StageActorView {
  actorId: string;
  cue: ActorCue;
  sprite: ResolvedActorSprite | null;
}

export interface StagePresentationPart {
  type: "dialogue" | "action";
  text: string;
}

export interface TranscriptLine {
  index: number;
  speaker: string | null;
  text: string;
  location: string;
  parts?: StagePresentationPart[];
  emotion?: string;
  subtitle?: string;
}

export interface TodayScheduleView {
  date: string;
  label: string;
  activities: { id: string; time: string; title: string }[];
}

export interface CommissionView {
  id: string;
  title: string;
  request: string;
  receivedAt: string;
  stage: "seen" | "accepted" | "prepared" | "completed";
}

export interface MaintenanceSummary {
  pending: boolean;
  memoryProcessed: number;
  memoryRecorded: number;
  cognitionProcessed: number;
  cognitionRevised: number;
  errors: string[];
}

export interface OpeningDateNode {
  date: string;
  time: string;
  title: string;
  era: string;
  summary: string;
  tags: readonly string[];
  storyHints: readonly string[];
}
