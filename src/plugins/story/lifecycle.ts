import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import { parseStoryTime, type StoryFactsV1 } from "../../sdk/services/story.ts";
import {
  STORY_LIFECYCLE_V1, STORY_LIFECYCLE_INGEST, STORY_LIFECYCLE_TICK, STORY_OFFER_READY, STORY_OUTCOMES_V1,
  type StoryLifecycleState, type StoryLifecycleV1,
} from "../../sdk/services/story-lifecycle.ts";
import type { StoryConditionV1 } from "../../sdk/services/story-rules.ts";
import { STORY_LIFECYCLE_LOOKUP_V1, type StoryLifecycleLookupV1 } from "../../sdk/services/story-node-view.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { compileLifecycle } from "./lifecycle-config.ts";

type State = { cursor: number; nodes: Record<string, StoryLifecycleState> };
const pending = (): StoryLifecycleState => ({ phase: "pending", attempt: 0 });
const terminal = (state: StoryLifecycleState) => ["resolved", "invalidated", "expired", "historical"].includes(state.phase);
const storyEvents = new Set(["story.triggered", "story.expired", "story.historical"]);

export function storyLifecycle(readiness: string): PluginModule {
  return {
    id: "story-lifecycle", version: "1.0.0", inject: [DOMAIN_REGISTRY, WORLD_CLOCK_V1, readiness],
    provides: [STORY_LIFECYCLE_V1, STORY_OUTCOMES_V1, STORY_LIFECYCLE_LOOKUP_V1],
    apply(ctx, config) {
      const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
      const condition = ctx.get(readiness) as StoryConditionV1;
      if (typeof condition?.matches !== "function") throw Error("story_lifecycle_config_invalid");
      const { definitions, bindings, outcomes } = compileLifecycle(readiness, config);
      const handles = new Set([...storyEvents, ...bindings.keys()]);
      const now = () => { const { date, time } = clock.view(); return `${date}T${time}`; };
      const stamp = (point: number) => new Date(point).toISOString().slice(0, 19);
      function stateFor(state: State, id: string) { return Object.hasOwn(state.nodes, id) ? state.nodes[id] : pending(); }
      function tick(state: State, id: string) {
        const row = definitions.get(id)!;
        const progress = stateFor(state, id);
        if (terminal(progress)) return null;
        const at = now(), point = parseStoryTime(at);
        if (point >= row.deadline) return {
          type: "story-life.closed",
          payload: { id, progress: { phase: "expired", attempt: progress.attempt, outcome: {
            key: "deadline-expired", summary: "剧情期限已结束", evidenceIds: [], resolvedAt: stamp(row.deadline),
          } } },
        };
        if (!progress.eligible || progress.offered || progress.phase === "active" || progress.attempt >= row.attempts ||
            (progress.retryAt && point < parseStoryTime(progress.retryAt)) || !condition.matches(row.conditionId)) return null;
        return { type: STORY_OFFER_READY, payload: { id, at, deadline: stamp(row.deadline),
          progress: { ...progress, attempt: progress.attempt + 1, eligible: true, offered: true } } };
      }
      const domain = domainRegistry(ctx).register({
        namespace: "story-life", initial: { cursor: 0, nodes: {} },
        commands: {
          [STORY_LIFECYCLE_INGEST](raw, input) {
            const state = raw as unknown as State;
            if (!Array.isArray(input) || !input.length || input.length > 32) throw Error("story_lifecycle_batch_invalid");
            let cursor = state.cursor;
            const changes: Record<string, StoryLifecycleState> = {};
            const current = (id: string) => changes[id] ?? stateFor(state, id);
            for (const item of input) {
              const { sequence, type, payload } = object(item);
              if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= cursor ||
                  typeof type !== "string" || !handles.has(type)) throw Error("story_lifecycle_source_invalid");
              cursor = sequence;
              const event = object(payload);
              if (storyEvents.has(type)) {
                const source = object(event.progress), id = String(source.id);
                if (!definitions.has(id)) continue;
                const state = current(id);
                if (terminal(state)) continue;
                if (type === "story.triggered") changes[id] = { ...state, eligible: true };
                if (type === "story.historical") changes[id] = { phase: "historical", attempt: state.attempt };
                if (type === "story.expired") changes[id] = {
                  phase: "expired", attempt: state.attempt, outcome: { key: "deadline-expired", summary: "剧情期限已结束",
                    evidenceIds: [sequence], resolvedAt: string(source.at) },
                };
                continue;
              }
              for (const { row, rule } of bindings.get(type) ?? []) {
                if (rule.entity !== event.id) continue;
                const state = current(row.id);
                if (terminal(state)) continue;
                const at = string(event.at), point = parseStoryTime(at);
                if (point >= row.deadline) continue;
                if (rule.effect === "invalidate" || rule.effect === "resolve" && state.phase === "active") {
                  const key = string(event.result);
                  if (!Object.hasOwn(rule.results, key)) throw Error("story_lifecycle_result_unknown");
                  changes[row.id] = { phase: rule.effect === "resolve" ? "resolved" : "invalidated", attempt: state.attempt,
                    outcome: { key, summary: string(rule.results[key]), evidenceIds: [sequence], resolvedAt: at } };
                } else if (state.offered && event.attempt === state.attempt) {
                  if (rule.effect === "activate") changes[row.id] = { phase: "active", attempt: state.attempt };
                  if (rule.effect === "wait") changes[row.id] = { ...state, attempt: state.attempt - 1, offered: false };
                  if (rule.effect === "defer") {
                    const retryAt = string(event.retryAt), retry = parseStoryTime(retryAt);
                    if (retry <= point || retry >= row.deadline || state.attempt >= row.attempts) throw Error("story_lifecycle_retry_invalid");
                    changes[row.id] = { phase: "deferred", attempt: state.attempt, eligible: true, retryAt };
                  }
                }
              }
            }
            return [{ type: "story-life.ingested", payload: { cursor, changes } as unknown as Json }];
          },
          [STORY_LIFECYCLE_TICK](raw, payload) {
            const id = string(object(payload).id);
            if (!definitions.has(id)) throw Error("story_lifecycle_node_unknown");
            const next = tick(raw as unknown as State, id);
            if (!next) throw Error("story_lifecycle_not_due");
            return [next as unknown as { type: string; payload: Json }];
          },
        },
        reducers: {
          "story-life.ingested": (raw, payload) => {
            const state = raw as unknown as State, { cursor, changes } = object(payload);
            return { cursor, nodes: { ...state.nodes, ...object(changes) } } as unknown as Json;
          },
          [STORY_OFFER_READY]: applyTick,
          "story-life.closed": applyTick,
        },
      });
      function applyTick(raw: Json, payload: Json): Json {
        const state = raw as unknown as State, { id, progress } = object(payload);
        return { cursor: state.cursor, nodes: { ...state.nodes, [String(id)]: progress } } as unknown as Json;
      }
      ctx.effect(() => domain.dispose);
      function find(id: string) {
        return definitions.has(id) ? stateFor(domain.read() as unknown as State, id) : null;
      }
      ctx.provide(STORY_LIFECYCLE_LOOKUP_V1, { find } satisfies StoryLifecycleLookupV1);
      ctx.provide(STORY_LIFECYCLE_V1, {
        status(id) {
          const state = find(id);
          if (!state) throw Error("story_lifecycle_node_unknown");
          return state;
        },
        cursor() { return (domain.read() as unknown as State).cursor; },
        handles: type => handles.has(type),
        due() {
          const state = domain.read() as unknown as State;
          return [...definitions.keys()].find(id => tick(state, id)) ?? null;
        },
      } satisfies StoryLifecycleV1);
      ctx.provide(STORY_OUTCOMES_V1, {
        occurredAt(ref) {
          const binding = outcomes.get(ref);
          if (!binding) return null;
          const state = stateFor(domain.read() as unknown as State, binding.id);
          return state.outcome?.key === binding.key ? state.outcome.resolvedAt : null;
        },
      } satisfies StoryFactsV1);
    },
  };
}
