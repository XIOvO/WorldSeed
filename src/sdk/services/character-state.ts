import type { AgentObservation } from "./agent.ts";
import type { ActionChoice, ActionDescriptor } from "./turn.ts";

export const CHARACTER_REPLY_V1 = "world.character-reply.v1";
export const CHARACTER_STATE_SOURCE = "world.context-source.character-state.v1";
export const UPDATE_CHARACTER_STATE = "character-state.update";
export const CHARACTER_STATE_CHANGED = "character-state.changed";

export const stateFields = ["attention", "emotion", "need", "goal", "intention", "plan", "body"] as const;
export type StateField = typeof stateFields[number];
type Note = { text: string; ttlSeconds?: number };
export type StateDelta = Partial<Record<Exclude<StateField, "plan">, Note | null>> & {
  plan?: (Note & { phase: "active" | "paused" }) | null;
};

/** Private candidate, scoped to the caller's observation. No actor or time selectors. */
export interface CharacterReplyV1 {
  reply(observation: AgentObservation, actions: readonly ActionDescriptor[], signal?: AbortSignal):
    Promise<{ choice: ActionChoice; changes: StateDelta }>;
}

const invalid = (): never => { throw Error("character_state_invalid"); };
function record(v: unknown): Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return invalid();
  return v as Record<string, unknown>;
}

/** Absent keeps the previous item. Explicit null clears it. */
export function parseStateDelta(input: unknown): StateDelta {
  const patch = record(input);
  for (const [key, value] of Object.entries(patch)) {
    if (!stateFields.some(field => field === key)) invalid();
    if (value === null) continue;
    const note = record(value);
    if (Object.keys(note).some(k => k !== "text" && k !== "ttlSeconds" && !(key === "plan" && k === "phase")) ||
        typeof note.text !== "string" || !note.text.trim() || note.text.length > 240 ||
        (key === "plan" && note.phase !== "active" && note.phase !== "paused") ||
        ("ttlSeconds" in note && (typeof note.ttlSeconds !== "number" || !Number.isSafeInteger(note.ttlSeconds) || note.ttlSeconds <= 0))) invalid();
  }
  return structuredClone(patch) as StateDelta;
}
