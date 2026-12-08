export const DIALOGUE_V1 = "world.dialogue.v1";
export interface DialogueV1 {
  available(): string[];
  history(): readonly { character: string; player: string; reply: string }[];
}
