import type { Command, Json, Receipt } from "../index.ts";
import type { AgentObservation } from "./agent.ts";
import type { PreparedTicket, PrepareResult } from "./prepared.ts";

export const DECISION_V1 = "world.decision.v1";
export const TURN_V1 = "world.turn.v1";
export const SCENE_V1 = "world.scene-observation.v1";
export interface TurnRequest { id: string; actors: readonly string[]; text: string; }
export interface ActionDescriptor { id: string; description: string; fields: readonly { name: string; description: string; maxLength: number }[]; }
export interface ActionChoice { capability: string; args: Record<string, string>; }
export interface ActionAvailability { actor: string; location: string; visibleCharacterIds: readonly string[]; }
/** One service per action; only the trusted coordinator sees commandType. */
export interface ActionCapability {
  readonly commandType: string;
  readonly descriptor: ActionDescriptor;
  available(context: Readonly<ActionAvailability>): boolean;
}
export interface DecisionV1 { decide(observation: AgentObservation, actions: readonly ActionDescriptor[], signal?: AbortSignal): Promise<ActionChoice>; }
export interface SceneV1 { observe(actor: string, text: string): AgentObservation; }
export interface TurnV1 {
  capabilities(): readonly ActionCapability[];
  observe(actor: string, text: string): AgentObservation;
  decide(observation: AgentObservation, actions: readonly ActionDescriptor[], signal?: AbortSignal): Promise<ActionChoice>;
}
/** The trusted application adapter alone receives this narrow port. */
export interface TurnCommitPort {
  prepare(command: Command, signal?: AbortSignal): PrepareResult;
  executePrepared(ticket: PreparedTicket, candidate: Json): Receipt;
  cancelPrepared(ticket: PreparedTicket): void;
}
export function validateChoice(value: unknown, actions: readonly ActionDescriptor[]): ActionChoice {
  const choice = value as Partial<ActionChoice> | null;
  const action = actions.find(item => item.id === choice?.capability);
  if (!action || !choice?.args || typeof choice.args !== "object" || Array.isArray(choice.args)) throw Error("action_unavailable");
  if (Object.keys(choice.args).length !== action.fields.length) throw Error("action_args_invalid");
  const entries = action.fields.map(field => {
    const value = Object.hasOwn(choice.args!, field.name) ? choice.args![field.name] : undefined;
    if (typeof value !== "string" || !value.trim() || value.length > field.maxLength) throw Error("action_args_invalid");
    return [field.name, value];
  });
  return { capability: action.id, args: Object.fromEntries(entries) };
}
