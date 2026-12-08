import type { Candidate, Json, Receipt } from "../index.ts";

export const PREPARED_REGISTRY = "worldSeed.prepared.v1";
export type PreparedHandler = (state: Json, request: Json, candidate: Json) => readonly Candidate[];
export interface PreparedRegistry {
  register(type: string, handler: PreparedHandler): () => void;
}

/** Host-owned identity, not a serializable credential or provider input. */
export interface PreparedTicket { readonly revision: number; }
export type PrepareResult = { kind: "ready"; ticket: PreparedTicket } | { kind: "committed"; receipt: Receipt };
