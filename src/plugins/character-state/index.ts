import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { CHARACTER_STATE_CHANGED, CHARACTER_STATE_SOURCE, UPDATE_CHARACTER_STATE, parseStateDelta,
  type StateDelta, type StateField } from "../../sdk/services/character-state.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { DIALOGUE_TRANSCRIPT_V1, type DialogueTranscriptV1 } from "../../sdk/services/dialogue-transcript.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";

type Item = { field: StateField; text: string; phase?: "active" | "paused"; since: number; until?: number };
type Actor = { actor: string; items: Item[] };
type State = { cursor: number; actors: Actor[] };
const invalid = (): never => { throw Error("character_state_invalid"); };
const live = (items: Item[], now: number) => items.filter(i => i.until === undefined || now < i.until);

function merge(items: Item[], delta: StateDelta, now: number): Item[] {
  const next = live(items, now).filter(i => !Object.hasOwn(delta, i.field));
  for (const field of Object.keys(delta) as StateField[]) {
    const note = delta[field];
    if (!note) continue;
    const item: Item = { field, text: note.text, since: now };
    if (field === "plan") item.phase = delta.plan!.phase;
    if (note.ttlSeconds !== undefined) {
      item.until = now + note.ttlSeconds;
      if (!Number.isSafeInteger(item.until)) invalid();
    }
    next.push(item);
  }
  return next;
}

export const characterState: PluginModule = {
  id: "character-state", version: "1.0.0",
  inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, WORLD_CLOCK_V1, DIALOGUE_TRANSCRIPT_V1],
  provides: [CHARACTER_STATE_SOURCE],
  apply(ctx, config) {
    if (config !== null) invalid();
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const transcript = ctx.get(DIALOGUE_TRANSCRIPT_V1) as DialogueTranscriptV1;
    const domain = domainRegistry(ctx).register({
      namespace: "character-state", initial: { cursor: 0, actors: [] }, commands: {},
      reducers: {
        [CHARACTER_STATE_CHANGED](state, payload) {
          const previous = state as State;
          const { cursor, updates, now } = payload as { cursor: number; now: number; updates: { actor: string; delta: StateDelta }[] };
          const byActor = new Map(previous.actors.map(a => [a.actor, a.items]));
          for (const { actor, delta } of updates) byActor.set(actor, merge(byActor.get(actor) ?? [], delta, now));
          const actors = Array.from(byActor, ([actor, items]) => ({ actor, items })).filter(a => a.items.length);
          return { cursor, actors };
        },
      },
    });
    ctx.effect(() => domain.dispose);
    const registry = ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
    const release = registry.register(UPDATE_CHARACTER_STATE, (s, request, candidate) => {
      // The preceding dialogue and clock steps are visible within the same transaction.
      const r = object(request), actors = r.actors, before = r.before;
      const lines = transcript.utterances();
      if (Object.keys(r).length !== 2 || typeof before !== "number" || !Number.isSafeInteger(before) ||
          before < (s as State).cursor || !Array.isArray(actors) || !actors.length || actors.length > 8 ||
          new Set(actors).size !== actors.length || lines.length !== before + actors.length + 1 ||
          lines[before]?.speaker !== null || !Array.isArray(candidate) || candidate.length !== actors.length) return invalid();
      const updates = actors.flatMap((actor, index) => {
        if (typeof actor !== "string" || lines[before + index + 1]?.speaker !== actor) return invalid();
        const delta = parseStateDelta(candidate[index]);
        return Object.keys(delta).length ? [{ actor, delta }] : [];
      });
      if (!updates.length) return invalid();
      return [{ type: CHARACTER_STATE_CHANGED, payload: { cursor: lines.length, now: clock.view().second, updates } }];
    });
    ctx.effect(() => release);
    ctx.provide(CHARACTER_STATE_SOURCE, {
      read(q) {
        if (q.scope !== "actor" || !q.visibleCharacterIds.includes(q.actorId)) return [];
        const state = domain.read() as State;
        const now = clock.view().second;
        const items = live(state.actors.find(a => a.actor === q.actorId)?.items ?? [], now);
        if (!items.length) return [];
        return [{
          id: "current-state", revision: Math.max(...items.map(i => i.since)) + "." + now,
          audience: { kind: "actor", actorId: q.actorId }, stability: "dynamic", priority: 100, required: true,
          text: JSON.stringify({ subjectiveState: items.map(({ field, text, phase, since, until }) => ({
            field, text, phase, elapsedSeconds: now - since, remainingSeconds: until === undefined ? undefined : until - now,
          })) }),
        }];
      },
    } satisfies ContextSourceV1);
  },
};
