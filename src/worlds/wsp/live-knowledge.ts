import type { Pack } from "./format.ts";
import { searchKnowledge, snippets, formatQueryForEmbedding } from "./knowledge.ts";
import type { EmbeddingV1 } from "../../sdk/services/embedding.ts";

export function calendarBrief(pack: Pack, at: string) {
  const daily = (time: unknown) => typeof time === "string" && time.slice(0, 10) === at.slice(0, 10);
  const flags = Object.fromEntries(
    pack.flags.map((f) => [f.id, !!f.initial || pack.calendar.some((n) => n.id === f.notice && n.at <= at)]),
  );
  const locations = new Map(pack.locations.map((l) => [l.id, l.name]));
  const schedule = pack.calendar
    .filter((c) => daily(c.at))
    .slice(0, 8)
    .map((c) => ({ at: c.at, title: c.title }));
  // Future scene coordinates are planning cues only. Do not send their outcome or private dialogue.
  const events = pack.events
    .filter((e) => daily(e.at) && !pack.hooks.some((h) => h.event === e.id))
    .sort(
      (a, b) =>
        Math.abs(Date.parse(a.at + "Z") - Date.parse(at + "Z")) -
        Math.abs(Date.parse(b.at + "Z") - Date.parse(at + "Z")),
    )
    .slice(0, 8)
    .map((e) => ({ at: e.at, place: locations.get(e.location), origin: e.origin, upcoming: e.at > at }));
  const opportunities = pack.hooks
    .filter(
      (h) =>
        h.opens <= at &&
        at < h.closes &&
        !h.after.length &&
        h.requires.every((f: string) => flags[f]) &&
        !h.excludes.some((f: string) => flags[f]),
    )
    .map((h) => ({ id: h.id, title: h.title, place: locations.get(h.location) }))
    .slice(0, 6);
  return { at, schedule, events, flags, opportunities };
}

// Narrow by time and audience first. Only rerank the bounded shortlist remotely.
export async function liveKnowledge(
  pack: Pack,
  at: string,
  query: string,
  encoder: EmbeddingV1 | null,
  signal: AbortSignal,
  actor?: string,
) {
  const clean = query.trim().slice(0, 800);
  if (!clean) return { hits: [], method: "empty" };
  const { hits } = searchKnowledge(pack, "live", clean, actor, true, at);
  if (encoder && hits.length > 1) {
    try {
      const [q, ...vectors] = await encoder.embed(
        [formatQueryForEmbedding(clean, encoder.space), ...hits.map((h) => h.text)],
        AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      );
      const norm = (v: readonly number[]) => Math.sqrt(v.reduce((n, x) => n + x * x, 0));
      const scores = hits.map((h, i) => ({
        h,
        score: h.score + vectors[i].reduce((s, x, j) => s + x * q[j], 0) / (norm(q) * norm(vectors[i])),
      }));
      return {
        hits: snippets({ hits: scores.sort((a, b) => b.score - a.score).map((x) => x.h) }),
        method: "embedding",
      };
    } catch {
      signal.throwIfAborted();
      return { hits: snippets({ hits }), method: "fallback" };
    }
  }
  return { hits: snippets({ hits }), method: "local" };
}
