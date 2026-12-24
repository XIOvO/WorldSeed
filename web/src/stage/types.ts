import type { Container } from "pixi.js";
import type { ResolvedActorSprite, StageActorView } from "../types.ts";

export interface StageSnapshot {
  backgroundUrl: string | null;
  timeOfDay: "day" | "sunset" | "night";
  actors: StageActorView[];
  highlightedActorId: string | null;
  viewportInsetLeft?: number;
  viewportInsetRight?: number;
}

/**
 * Abstraction for a single character on stage.
 * Slice 1 uses SpriteActorRenderer (PNG differentials + mouth patch lip-sync).
 * Future Live2D / Spine renderers can implement this same contract.
 */
export interface ActorRenderer {
  readonly actorId: string;
  readonly view: Container;
  setSprite(sprite: ResolvedActorSprite | null): void;
  setTargetPosition(x: number, bottomY: number, stageHeight: number, immediate?: boolean): void;
  setHighlighted(highlighted: boolean, dimmed: boolean): void;
  setSpeaking(speaking: boolean): void;
  fadeOut?(): void;
  isFadedOut?(): boolean;
  tick(dtMs: number): void;
  destroy(): void;
}
