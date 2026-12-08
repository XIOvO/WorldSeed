import type { EvidenceRecord } from "./evidence.ts";
export const DAILY_MEMORY_V2 = "world.memory.v2";
export const DAILY_GENERATOR_V2 = "world.memory-generator.v2";
export const DAILY_COMMIT = "daily-memory.consolidate";
export type DayRange = { day: number; after: number; through: number; evidenceThrough: number };
export type DailyBrief = { actorId: string; day: number; evidence: EvidenceRecord[]; cognition: string[] };
export type EntryProposal = { content: string; importance: number; emotions: string[]; cues: string[]; evidenceIds: string[] };
export type DailyProposal = { entries: EntryProposal[]; summary: string };
export type DailyMemory = { actorId: string; day: number; entries: (EntryProposal & { id: string })[]; summary: string };
export interface DailyGeneratorV2 {
  /** True means this entire input fits the provider's configured conservative budget. */
  fits(brief: DailyBrief): boolean;
  generate(brief: DailyBrief, signal?: AbortSignal): Promise<unknown>;
}
export interface DailyMemoryV2 {
  actors(): readonly string[];
  nextDay(actorId: string): number;
  plan(actorId: string, range: DayRange): DailyBrief;
  read(actorId: string): readonly DailyMemory[];
}
export function parseDailyProposal(v: unknown): DailyProposal {
  const fail = (): never => { throw Error("daily_proposal_invalid"); };
  const obj = (x: unknown): Record<string, unknown> => x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : fail();
  const str = (x: unknown, max: number, empty = false): string => typeof x === "string" && x.length <= max && (empty || x.trim()) ? x : fail();
  const arr = (x: unknown, max: number): unknown[] => Array.isArray(x) && x.length <= max ? x : fail();
  const p = obj(v);
  if (Object.keys(p).length !== 2) fail();
  const entries = arr(p.entries, 256).map(x => {
    const e = obj(x);
    if (Object.keys(e).length !== 5 || typeof e.importance !== "number" || !Number.isFinite(e.importance) || e.importance < 0 || e.importance > 1) return fail();
    const evidenceIds = arr(e.evidenceIds, 256).map(id => str(id, 1000));
    if (!evidenceIds.length || new Set(evidenceIds).size !== evidenceIds.length) return fail();
    return { content: str(e.content, 1000), importance: e.importance, emotions: arr(e.emotions, 8).map(t => str(t, 100)), cues: arr(e.cues, 12).map(t => str(t, 100)), evidenceIds };
  });
  const summary = str(p.summary, 8000, !entries.length);
  if (!entries.length && summary !== "") fail();
  return { entries, summary };
}
