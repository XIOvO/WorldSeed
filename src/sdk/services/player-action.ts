export const PLAYER_ACTION_INTERPRETER_V1 = "world.player-action-interpreter.v1";
export interface PlayerActionContext {
  location: string;
  exits: readonly string[];
  visibleCharacters: readonly string[];
  recentDialogue: readonly { character: string; player: string; reply: string }[];
}
export type PlayerAction = {kind:"move";destination:string} | {kind:"invite";destination:string;companion:string} | {kind:"wait";seconds:number};
export type PlayerInterpretation =
  | {kind:"dialogue";speech:string}
  | {kind:"candidate";action:PlayerAction;speech:string|null}
  | {kind:"clarify";reason:string}
  | {kind:"unavailable";reason:string};
export interface PlayerActionInterpreterV1 { interpret(text:string,context:PlayerActionContext,signal?:AbortSignal):Promise<PlayerInterpretation>; }
/** A UI receives only this preview. It is not a settlement ticket. */
export interface PlayerActionPreview { id:string; action:PlayerAction; speech:string|null; input:string; }
/** Trusted application handoff. B3 consumes this in the same live session and revalidates before settlement. */
export interface ConfirmedPlayerAction { revision:number; action:PlayerAction; speech:string|null; input:string; }
