export const PLAYER_DIALOGUE_VIEW_V1 = "world.player-dialogue-view.v1";

export interface PlayerDialogueTurn { character: string; player: string; reply: string }
export interface PlayerDialogueViewV1 {
  /** Recent dialogue witnessed by the player in the current scene. */
  recent(): readonly PlayerDialogueTurn[];
}
