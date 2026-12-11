import { object, string, type Candidate, type Json } from "../../sdk/index.ts";
import { parseStoryTime, type StoryProgress } from "../../sdk/services/story.ts";
import type { StoryLifecycleState } from "../../sdk/services/story-lifecycle.ts";
import type { StoryConditionV1 } from "../../sdk/services/story-rules.ts";
import { UNIFIED_STORY_INGEST, UNIFIED_STORY_OFFER_READY, UNIFIED_STORY_TICK, type StoryNodeState } from "../../sdk/services/unified-story.ts";
import type { WorldClockV1 } from "../../sdk/services/world-clock.ts";
import type { compileLifecycle } from "./lifecycle-config.ts";

export type UnifiedState = { version: 1; batch: number; cursor: number; nodes: Record<string, StoryNodeState> };
const pending = (): StoryNodeState => ({ phase: "pending" });
const terminal = ({ phase }: StoryNodeState) => phase === "historical" || phase === "resolved" || phase === "invalidated" || phase === "expired";
export const storyTime = (point: number) => new Date(point).toISOString().slice(0, 19);
export const initialUnifiedState: UnifiedState = { version: 1, batch: 0, cursor: 0, nodes: {} };

export function readUnifiedState(raw: Json): UnifiedState {
  if (object(raw).version !== 1) throw Error("unified_story_state_version_unsupported");
  return raw as unknown as UnifiedState;
}

export function nodeState(state: UnifiedState, id: string) {
  return Object.hasOwn(state.nodes, id) ? state.nodes[id] : pending();
}

export function storyProgress(id: string, node: StoryNodeState, managed: boolean): StoryProgress | undefined {
  if (node.historicalAt) return { id, phase: "historical", at: node.historicalAt };
  if (node.triggeredAt) {
    if (!managed && node.phase === "resolved" && node.endedAt) {
      return { id, phase: "completed", at: node.endedAt, triggeredAt: node.triggeredAt };
    }
    return { id, phase: "triggered", at: node.triggeredAt };
  }
  if (node.phase === "expired" && node.endedAt) return { id, phase: "expired", at: node.endedAt };
}

export function applyStoryProgress(node: StoryNodeState, change: StoryProgress, managed: boolean): StoryNodeState {
  switch (change.phase) {
    case "triggered": return { ...node, triggeredAt: change.at };
    case "historical": return { phase: "historical", historicalAt: change.at };
    case "completed": return { ...node, phase: "resolved", endedAt: change.at };
    case "expired":
      if (terminal(node)) return node;
      return { ...node, phase: "expired", endedAt: change.at, ...(managed ? {
        outcome: { key: "deadline-expired", summary: "剧情期限已结束", evidenceIds: [], resolvedAt: change.at },
      } : {}) };
  }
}

export function lifecycleProgress(node: StoryNodeState): StoryLifecycleState {
  return { phase: node.phase, attempt: node.progress?.attempt ?? 0,
    ...(node.phase === "pending" && node.triggeredAt || node.phase === "deferred" ? { eligible: true } : {}),
    ...(node.progress?.offered === undefined ? {} : { offered: node.progress.offered }),
    ...(node.progress?.retryAt ? { retryAt: node.progress.retryAt } : {}),
    ...(node.outcome ? { outcome: node.outcome } : {}),
  };
}

const toJson = (state: unknown) => state as Json;

export function unifiedLifecycle(catalog: ReturnType<typeof compileLifecycle>, condition: StoryConditionV1, clock: WorldClockV1) {
  const { definitions, bindings, outcomes } = catalog;
  if (typeof condition?.matches !== "function") throw Error("story_lifecycle_config_invalid");
  function tick(state: UnifiedState, id: string): Candidate | null {
    const row = definitions.get(id)!;
    const node = nodeState(state, id);
    if (terminal(node)) return null;
    const { date, time } = clock.view(), at = `${date}T${time}`, point = parseStoryTime(at);
    const attempt = node.progress?.attempt ?? 0;
    if (point >= row.deadline) {
      const endedAt = storyTime(row.deadline);
      return { type: "story.closed", payload: toJson({ id, node: { ...node, phase: "expired", endedAt,
        progress: { attempt }, outcome: { key: "deadline-expired", summary: "剧情期限已结束", evidenceIds: [], resolvedAt: endedAt },
      } }) };
    }
    if (!node.triggeredAt || node.progress?.offered || node.phase === "active" || attempt >= row.attempts ||
        (node.progress?.retryAt && point < parseStoryTime(node.progress.retryAt)) || !condition.matches(row.conditionId)) return null;
    const next = { ...node, progress: { ...node.progress, attempt: attempt + 1, offered: true } };
    return { type: UNIFIED_STORY_OFFER_READY, payload: toJson({
      id, at, deadline: storyTime(row.deadline), progress: lifecycleProgress(next), node: next,
    }) };
  }

  function ingest(raw: Json, input: Json): Candidate[] {
    const state = readUnifiedState(raw);
    if (!Array.isArray(input) || !input.length || input.length > 32) throw Error("story_lifecycle_batch_invalid");
    let cursor = state.cursor;
    const changes: Record<string, StoryNodeState> = {};
    for (const item of input) {
      const { sequence, type, payload } = object(item);
      if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= cursor ||
          typeof type !== "string" || !bindings.has(type)) throw Error("story_lifecycle_source_invalid");
      cursor = sequence;
      const event = object(payload);
      for (const { row, rule } of bindings.get(type)!) {
        if (rule.entity !== event.id) continue;
        const node = changes[row.id] ?? nodeState(state, row.id);
        if (terminal(node)) continue;
        const at = string(event.at), point = parseStoryTime(at), attempt = node.progress?.attempt ?? 0;
        if (point >= row.deadline ||
            (rule.effect !== "invalidate" && (!node.triggeredAt || point < parseStoryTime(node.triggeredAt))) ||
            (node.startedAt && point < parseStoryTime(node.startedAt))) continue;
        if (rule.effect === "invalidate" || rule.effect === "resolve" && node.phase === "active") {
          const key = string(event.result);
          if (!Object.hasOwn(rule.results, key)) throw Error("story_lifecycle_result_unknown");
          changes[row.id] = { ...node, phase: rule.effect === "resolve" ? "resolved" : "invalidated", endedAt: at,
            progress: { attempt }, outcome: { key, summary: string(rule.results[key]), evidenceIds: [sequence], resolvedAt: at } };
        } else if (node.progress?.offered && event.attempt === attempt) {
          if (rule.effect === "activate") changes[row.id] = { ...node, phase: "active", startedAt: at, progress: { attempt } };
          if (rule.effect === "wait") changes[row.id] = { ...node, progress: { ...node.progress, attempt: attempt - 1, offered: false } };
          if (rule.effect === "defer") {
            const retryAt = string(event.retryAt), retry = parseStoryTime(retryAt);
            if (retry <= point || retry >= row.deadline || attempt >= row.attempts) throw Error("story_lifecycle_retry_invalid");
            changes[row.id] = { ...node, phase: "deferred", progress: { attempt, retryAt } };
          }
        }
      }
    }
    return [{ type: "story.lifecycle-ingested", payload: toJson({ cursor, changes }) }];
  }

  function putNode(raw: Json, payload: Json): Json {
    const state = readUnifiedState(raw), { id, node } = object(payload);
    return toJson({ ...state, nodes: { ...state.nodes, [string(id)]: node } });
  }

  return {
    managed: (id: string) => definitions.has(id),
    ids: [...definitions.keys()],
    handles: (type: string) => bindings.has(type),
    due: (state: UnifiedState) => [...definitions.keys()].find(id => tick(state, id)) ?? null,
    occurredAt(state: UnifiedState, ref: string) {
      const binding = outcomes.get(ref), outcome = binding && nodeState(state, binding.id).outcome;
      return outcome && outcome.key === binding?.key ? outcome.resolvedAt : null;
    },
    commands: {
      [UNIFIED_STORY_INGEST]: ingest,
      [UNIFIED_STORY_TICK](raw: Json, payload: Json): Candidate[] {
        const id = string(object(payload).id);
        if (!definitions.has(id)) throw Error("story_lifecycle_node_unknown");
        const next = tick(readUnifiedState(raw), id);
        if (!next) throw Error("story_lifecycle_not_due");
        return [next];
      },
    },
    reducers: {
      [UNIFIED_STORY_OFFER_READY]: putNode,
      "story.closed": putNode,
      "story.lifecycle-ingested"(raw: Json, payload: Json): Json {
        const state = readUnifiedState(raw), { cursor, changes } = object(payload);
        return toJson({ ...state, cursor, nodes: { ...state.nodes, ...object(changes) } });
      },
    },
  };
}
