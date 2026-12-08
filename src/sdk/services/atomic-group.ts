import type { Json, Receipt } from "../index.ts";

/** Host-only settlement plan; registered owners still validate their own commands. */
export interface GroupStep { type: string; payload: Json; mode: "sync" | "prepared"; }
export interface GroupRequest { id: string; steps: readonly GroupStep[]; }
export interface GroupTicket { readonly revision: number; readonly kind: "atomic-group"; }
export type GroupPrepareResult = { kind: "ready"; ticket: GroupTicket } | { kind: "committed"; receipt: Receipt };
export interface AtomicGroupPort {
  prepareGroup(request: GroupRequest, signal?: AbortSignal): GroupPrepareResult;
  executeGroup(ticket: GroupTicket, candidates: readonly Json[]): Receipt;
  cancelGroup(ticket: GroupTicket): void;
}
