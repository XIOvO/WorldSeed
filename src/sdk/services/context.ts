import type { AgentObservation } from "./agent.ts";
import type { ActionDescriptor } from "./turn.ts";

/** Model-neutral, read-only context fragments. A source owns its visibility decision. */
export const CONTEXT_V1 = "world.context.v1";
export type ContextAudience = { kind: "public" } | { kind: "actor"; actorId: string };
export type ContextQuery = { scope: "public" } | { scope: "actor"; actorId: string; location: string; visibleCharacterIds: readonly string[]; playerText: string };
export interface ContextFragment {
  id: string;
  revision: string;
  audience: ContextAudience;
  stability: "stable" | "long-term" | "dynamic";
  priority: number;
  required: boolean;
  text: string;
}
export interface ContextSourceV1 { read(query: Readonly<ContextQuery>): readonly ContextFragment[]; }
export interface ContextSourceBinding { service: string; scope: "public" | "actor"; }
export interface BuiltContext {
  publicPrefix: string;
  stablePrefix: string;
  prompt: string;
  omitted: number;
}
export interface ContextV1 { build(observation: AgentObservation, actions: readonly ActionDescriptor[]): BuiltContext; }
