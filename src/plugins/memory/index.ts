import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { EVIDENCE_V1, type EvidenceRecord, type EvidenceV1 } from "../../sdk/services/evidence.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import { MEMORY_COMMIT, MEMORY_V1, parseMemoryProposal, type EpisodeMemory, type MemoryBrief, type MemoryV1, type MemoryWindow } from "../../sdk/services/memory.ts";

type ActorState = { actorId: string; cursor: number; episodes: EpisodeMemory[] };
type State = { schemaVersion: 1; actors: ActorState[] };
const invalid = (): never => { throw Error("memory_invalid"); };
const str = (v: unknown, max: number): string => typeof v === "string" && v.trim() && v.length <= max ? v : invalid();
const num = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max ? v : invalid();
const state = (v: Json): State => { const s = object(v); if (s.schemaVersion !== 1 || !Array.isArray(s.actors)) return invalid(); return s as unknown as State; };
const actor = (s: State, id: string): ActorState => s.actors.find(a => a.actorId === id) ?? invalid();

/** Memory keeps its own cursor and records, never changes evidence or cognition. */
export function memoryStore(cognitionSource?: string): PluginModule {
  return { id: "memory", version: "1.0.0", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, EVIDENCE_V1, ...(cognitionSource ? [cognitionSource] : [])], provides: [MEMORY_V1], apply(ctx, config) {
    const c = object(config), threshold = num(c.threshold ?? 3, 1, 6), maxEvents = num(c.maxEvents ?? 6, threshold, 6);
    if (c.cognitionSource !== (cognitionSource ?? null) || (cognitionSource && !/^world\.context-source\.[a-z0-9-]+\.v1$/.test(cognitionSource)) || !Array.isArray(c.actors) || !c.actors.length || c.actors.length > 128) invalid();
    const actors = (c.actors as Json[]).map(v => str(v, 160));
    if (new Set(actors).size !== actors.length) invalid();
    const evidence = ctx.get(EVIDENCE_V1) as EvidenceV1;
    const cognition = cognitionSource ? ctx.get(cognitionSource) as ContextSourceV1 : undefined;
    const select = (a: ActorState, flush: boolean): { window: MemoryWindow; evidence: EvidenceRecord[] } | undefined => {
      // Stable sort retains the projector's order within one source event (player speech, then reply).
      const pending = [...evidence.read(a.actorId)].filter(e => e.sourceSequence > a.cursor).sort((x, y) => x.sourceSequence - y.sourceSequence);
      if (!pending.length) return;
      const location = pending[0].location, sequences = new Set<number>(), records: EvidenceRecord[] = [];
      let sceneEnded = false;
      for (const e of pending) {
        if (e.recipientId !== a.actorId) throw Error("memory_source_actor_mismatch");
        if (e.location !== location) { sceneEnded = true; break; }
        if (!sequences.has(e.sourceSequence) && sequences.size >= maxEvents) break;
        sequences.add(e.sourceSequence); records.push(e);
      }
      if (!flush && !sceneEnded && sequences.size < threshold) return;
      return { window: { actorId: a.actorId, after: a.cursor, through: records.at(-1)!.sourceSequence, location, evidenceIds: records.map(e => e.id) }, evidence: records };
    };
    const domain = domainRegistry(ctx).register({ namespace: "memory", initial: { schemaVersion: 1, actors: actors.map(actorId => ({ actorId, cursor: 0, episodes: [] })) }, commands: {}, reducers: {
      "memory.consolidated": (current, payload) => {
        const s = state(current), p = object(payload), a = actor(s, str(p.actorId, 160)), after = num(p.after, 0), through = num(p.through, after + 1);
        if (a.cursor !== after) throw Error("memory_window_stale");
        const episode = p.episode === null ? undefined : p.episode as unknown as EpisodeMemory;
        return { schemaVersion: 1, actors: s.actors.map(item => item.actorId === a.actorId ? { ...item, cursor: through, episodes: episode ? [...item.episodes, episode] : item.episodes } : item) };
      },
    } });
    ctx.effect(() => domain.dispose);
    const dispose = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(MEMORY_COMMIT, (current, request, candidate) => {
      const r = object(request), a = actor(state(current), str(r.actorId, 160)), selected = select(a, true);
      if (!selected || r.after !== selected.window.after || r.through !== selected.window.through || r.location !== selected.window.location || JSON.stringify(r.evidenceIds) !== JSON.stringify(selected.window.evidenceIds)) throw Error("memory_window_stale");
      const proposal = parseMemoryProposal(candidate), refs = new Map(selected.evidence.map(e => [e.id, e]));
      let episode: EpisodeMemory | null = null;
      if (proposal.remember) {
        if (proposal.evidenceIds.some(id => !refs.has(id)) || proposal.details.some(d => !proposal.evidenceIds.includes(d.evidenceId) || !refs.get(d.evidenceId)?.text.includes(d.quote))) throw Error("memory_evidence_invalid");
        episode = { ...proposal, id: JSON.stringify([a.actorId, selected.window.after, selected.window.through]), actorId: a.actorId, location: selected.window.location, sourceFrom: selected.evidence[0].sourceSequence, sourceThrough: selected.window.through, version: 1 };
      }
      return [{ type: "memory.consolidated", payload: { actorId: a.actorId, after: selected.window.after, through: selected.window.through, episode } }];
    });
    ctx.effect(() => dispose);
    const service: MemoryV1 = {
      actors: () => [...actors], cursor: id => actor(state(domain.read()), id).cursor,
      read: id => actor(state(domain.read()), id).episodes,
      plan(id, flush = false): MemoryBrief | undefined {
        const selected = select(actor(state(domain.read()), id), flush);
        if (!selected) return;
        const fragments = cognition?.read({ scope: "actor", actorId: id, location: selected.window.location, visibleCharacterIds: [id], playerText: "" }) ?? [];
        const context = fragments.filter(f => f.audience.kind === "actor" && f.audience.actorId === id && f.stability !== "dynamic").map(f => f.text);
        if (context.join("\n").length > 40_000) throw Error("memory_cognition_too_large");
        return { ...selected, cognition: context };
      },
    };
    ctx.provide(MEMORY_V1, service);
  } };
}
