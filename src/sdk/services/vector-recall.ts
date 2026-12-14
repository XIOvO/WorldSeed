import type { EmbeddingV1 } from "./embedding.ts";
import type { RecallQuery } from "./recall.ts";

export const VECTOR_SOURCE_V1 = "world.memory-candidate.vector.v1";
export const VECTOR_RECALL_V1 = "world.vector-recall.v1";

export type VectorEntry = { id: string; day: number; content: string; evidenceIds: readonly string[] };
export type VectorHit = { id: string; relevance: number };
export interface VectorBatch {
  actorId: string;
  /** Complete authorized snapshot for this actor or, when specified, for just one day. */
  entries: readonly VectorEntry[];
  day?: number;
  text?: string;
  rebuild?: boolean;
  current(): boolean;
  signal: AbortSignal;
}
export interface VectorStore {
  prepare(batch: VectorBatch, encoder: EmbeddingV1): Promise<{ hits: VectorHit[]; encoded: number }>;
  close(): void;
}
export interface VectorRecallV1 {
  /** Only this synchronous build may consume the prepared candidates. */
  withQuery<T>(actor: string, text: string, build: () => T, signal?: AbortSignal): Promise<T>;
  refresh(actor: string, rebuild?: boolean, signal?: AbortSignal): Promise<number>;
}
export type AllowEncoding = (actor: string, item:
  | { kind: "query"; text: string }
  | { kind: "entry"; id: string; day: number; text: string; evidenceIds: readonly string[] }) => boolean;

/** Narrow deterministic interpretation of explicit logical dates; ambiguous dates stay unfiltered. */
export function dateFilter(text: string, today: number): Pick<RecallQuery, "day" | "overview"> | null {
  const days = new Set<number>();
  for (const m of text.normalize("NFKC").matchAll(/第\s*(\d+)\s*[日天]/g)) days.add(Number(m[1]));
  for (const [word, offset] of [["今天", 0], ["昨天", 1], ["前天", 2]] as const) if (text.includes(word)) days.add(today - offset);
  if (days.size !== 1) return {};
  const day = [...days][0];
  if (!Number.isSafeInteger(day) || day < 1 || day > today) return null;
  return { day, overview: /发生了什么|做了什么|经历了什么|日记|回顾|总结|概览|过得怎么样/.test(text) };
}
