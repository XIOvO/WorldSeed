import type { Context } from "@deepseek-ai/cordis";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };
export interface Command { id: string; type: string; payload: Json; }
export interface Candidate { type: string; payload: Json; }
export interface Event extends Candidate { sequence: number; commandId: string; }
export interface Receipt { commandId: string; events: Event[]; revision: number; }

/** Feature-owned state. Only its commands and reducers may mutate it via candidates. */
export interface DomainDefinition {
  namespace: string;
  initial: Json;
  commands: Record<string, (state: Json, payload: Json) => readonly Candidate[]>;
  reducers: Record<string, (state: Json, payload: Json) => Json>;
}

export interface DomainRegistry {
  register(definition: DomainDefinition): { read(): Json; dispose(): void };
}
export const DOMAIN_REGISTRY = "worldSeed.domains.v1";

/** Trusted module metadata; Cordis owns actual injection, services and effects. */
export interface PluginModule {
  readonly id: string;
  readonly version: string;
  readonly inject: readonly string[];
  readonly provides: readonly string[];
  apply(ctx: Context, config: Json): void | Promise<void>;
}
export interface WorldProfile {
  readonly id: string;
  readonly plugins: readonly { module: PluginModule; config: Json }[];
}

export function domainRegistry(ctx: Context): DomainRegistry {
  const registry = ctx.get(DOMAIN_REGISTRY) as DomainRegistry | undefined;
  if (!registry) throw new Error("domain_registry_unavailable");
  return registry;
}

export function object(value: Json): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("object_required");
  return value;
}
export function string(value: Json | undefined): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("string_required");
  return value;
}
