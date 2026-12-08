import type { EvidenceRecord } from "./evidence.ts";

export const MEMORY_V1 = "world.memory.v1";
export const MEMORY_GENERATOR_V1 = "world.memory-generator.v1";
export const MEMORY_COMMIT = "memory.consolidate";
export type MemoryWindow = { actorId: string; after: number; through: number; location: string; evidenceIds: string[] };
export type MemoryBrief = { window: MemoryWindow; evidence: EvidenceRecord[]; cognition: string[] };
export type MemoryProposal = { remember: false } | { remember: true; summary: string; interpretation: string; emotions: string[]; cues: string[]; importance: number; evidenceIds: string[]; details: { evidenceId: string; quote: string }[] };
export type EpisodeMemory = Extract<MemoryProposal, { remember: true }> & { id: string; actorId: string; location: string; sourceFrom: number; sourceThrough: number; version: 1 };
export interface MemoryGeneratorV1 { generate(brief: MemoryBrief, signal?: AbortSignal): Promise<unknown>; }
export interface MemoryV1 {
  actors(): readonly string[];
  cursor(actorId: string): number;
  plan(actorId: string, flush?: boolean): MemoryBrief | undefined;
  read(actorId: string): readonly EpisodeMemory[];
}

/** Shared structural check; only the memory owner can verify source authorization. */
export function parseMemoryProposal(value: unknown): MemoryProposal {
  const fail = (): never => { throw Error("memory_proposal_invalid"); };
  const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : fail();
  const text = (v: unknown, max: number): string => typeof v === "string" && v.trim() && v.length <= max ? v : fail();
  const array = (v: unknown, min: number, max: number): unknown[] => Array.isArray(v) && v.length >= min && v.length <= max ? v : fail();
  const p = record(value);
  if (p.remember === false && Object.keys(p).length === 1) return { remember: false };
  if (p.remember !== true || Object.keys(p).length !== 8 || typeof p.importance !== "number" || !Number.isFinite(p.importance) || p.importance < 0 || p.importance > 1) return fail();
  const evidenceIds = array(p.evidenceIds, 1, 32).map(v => text(v, 1000));
  if (new Set(evidenceIds).size !== evidenceIds.length) return fail();
  const details = array(p.details, 0, 6).map(v => { const d = record(v); if (Object.keys(d).length !== 2) return fail(); return { evidenceId: text(d.evidenceId, 1000), quote: text(d.quote, 400) }; });
  return { remember: true, summary: text(p.summary, 2000), interpretation: text(p.interpretation, 2000), emotions: array(p.emotions, 0, 8).map(v => text(v, 100)), cues: array(p.cues, 0, 12).map(v => text(v, 100)), importance: p.importance, evidenceIds, details };
}
