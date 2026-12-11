import type { OpeningForm, OpeningRecord } from "../../sdk/services/opening.ts";
import { parseStoryTime, type StoryFactRef, type StoryPhase, type StoryProgress } from "../../sdk/services/story.ts";
import type { StoryConditionServiceName, StoryConditionV1, StoryFlagsV1, StoryRules } from "../../sdk/services/story-rules.ts";
import { identifier, invalid, record, validFactsService } from "./catalog.ts";

type Truth = boolean | undefined;
type Test = (point: number) => Truth;
export type Anchor = (origin: number) => number;
export type ConditionContext = {
  origin: number; now: number; opening: OpeningRecord;
  fact(ref: StoryFactRef): number | null;
  status(id: string): StoryProgress | undefined;
  flag(id: string): ReturnType<StoryFlagsV1["changes"]>;
  current(service: StoryConditionServiceName, id: string): boolean;
};
export type Condition = (context: ConditionContext, boundaries: Set<number>) => Test;

const phases = new Set(["historical", "triggered", "completed", "expired"]);

export function conditionCompiler(
  rules: StoryRules,
  form: OpeningForm,
  factServices: readonly string[],
  flags: StoryFlagsV1 | undefined,
  current: ReadonlyMap<string, StoryConditionV1>,
) {
  const anchors = new Map(Object.entries(rules.anchors ?? {}).map(([key, value]) => {
    if (identifier(key) === "opening" || typeof value !== "string") invalid();
    return [key, parseStoryTime(value)] as const;
  }));
  function time(value: unknown): Anchor {
    if (typeof value === "string") {
      const point = parseStoryTime(value);
      return () => point;
    }
    const row = record(value), key = identifier(row.anchor), offset = row.offsetSeconds ?? 0;
    if (Object.keys(row).some(field => field !== "anchor" && field !== "offsetSeconds") ||
      (key !== "opening" && !anchors.has(key)) || typeof offset !== "number" ||
      !Number.isSafeInteger(offset) || Math.abs(offset) > 315_576_000) return invalid();
    return origin => {
      const point = (key === "opening" ? origin : anchors.get(key)!) + offset * 1000;
      if (point < -62167219200000 || point > 253402300799000) throw Error("story_time_invalid");
      return point;
    };
  }

  function compile(raw: unknown) {
    const nodes = new Set<string>();
    let count = 0;
    function walk(value: unknown, depth: number): Condition {
      if (++count > 128 || depth > 12) return invalid();
      const row = record(value), keys = Object.keys(row);
      if (keys.length === 1 && (keys[0] === "all" || keys[0] === "any")) {
        const mode = keys[0], items = row[mode];
        if (!Array.isArray(items) || !items.length) return invalid();
        const children = items.map(item => walk(item, depth + 1));
        return (context, boundaries) => {
          const tests = children.map(child => child(context, boundaries));
          return point => {
            let unknown = false;
            for (const test of tests) {
              const result = test(point);
              if (result === (mode === "any")) return result;
              if (result === undefined) unknown = true;
            }
            return unknown ? undefined : mode === "all";
          };
        };
      }
      if (keys.length === 1 && keys[0] === "not") {
        const child = walk(row.not, depth + 1);
        return (context, boundaries) => {
          const test = child(context, boundaries);
          return point => { const value = test(point); return value === undefined ? undefined : !value; };
        };
      }
      if (keys.length === 1 && keys[0] === "time") {
        const resolve = time(row.time);
        return ({ origin }, boundaries) => {
          const at = resolve(origin); boundaries.add(at);
          return point => point >= at;
        };
      }
      if (keys.length === 1 && keys[0] === "fact") {
        const { service, id } = record(row.fact);
        if (!validFactsService(service) || !factServices.includes(service)) return invalid();
        const ref = { service, id: identifier(id) };
        return (context, boundaries) => {
          const at = context.fact(ref);
          if (at !== null) boundaries.add(at);
          return point => at !== null && point >= at;
        };
      }
      if (keys.length === 2 && Object.hasOwn(row, "node") && Object.hasOwn(row, "phase")) {
        // This tests Story's timeline. Use an outcome fact for actual lifecycle settlement.
        const id = identifier(row.node), phase = row.phase;
        if (typeof phase !== "string" || !phases.has(phase)) return invalid();
        nodes.add(id);
        return (context, boundaries) => {
          const state = context.status(id);
          if (!state) return () => false;
          const at = parseStoryTime(state.at), prior = state.triggeredAt ? parseStoryTime(state.triggeredAt) : null;
          boundaries.add(at);
          if (prior !== null) boundaries.add(prior);
          return point => point >= at ? state.phase === phase : phase === "triggered" && prior !== null && point >= prior;
        };
      }
      if (keys.length === 2 && Object.hasOwn(row, "flag") && (Object.hasOwn(row, "equals") || Object.hasOwn(row, "atLeast"))) {
        const id = identifier(row.flag), def = flags?.definition(id);
        const threshold = Object.hasOwn(row, "atLeast"), expected = threshold ? row.atLeast : row.equals;
        if (!def || (threshold && def.kind !== "number") ||
          (def.kind === "enum" ? typeof expected !== "string" || !def.values.includes(expected)
            : typeof expected !== def.kind || (typeof expected === "number" && !Number.isFinite(expected)))) return invalid();
        return (context, boundaries) => {
          const changes = context.flag(id).map(change => ({ at: parseStoryTime(change.at), value: change.value }));
          for (const change of changes) boundaries.add(change.at);
          return point => {
            let low = 0, high = changes.length;
            while (low < high) {
              const middle = (low + high) >>> 1;
              if (changes[middle].at <= point) low = middle + 1;
              else high = middle;
            }
            const value = low ? changes[low - 1].value : def.initial;
            return threshold ? typeof value === "number" && value >= (expected as number) : value === expected;
          };
        };
      }
      if (keys.length === 2 && Object.hasOwn(row, "opening") && Object.hasOwn(row, "equals")) {
        const key = identifier(row.opening), field = form.fields.find(item => item.id === key);
        const expected = row.equals;
        if (!field || typeof expected !== "string" || !expected.trim() ||
          (field.kind === "choice" ? !field.options.some(option => option.id === expected) : expected.length > field.maxLength)) return invalid();
        return ({ opening }) => () => Object.hasOwn(opening.answers, key) && opening.answers[key] === expected;
      }
      if (keys.length === 1 && keys[0] === "current") {
        const { service, id } = record(row.current);
        if (typeof service !== "string" || !current.has(service)) return invalid();
        const name = service as StoryConditionServiceName, key = identifier(id);
        return (context, boundaries) => {
          boundaries.add(context.now);
          return point => point === context.now ? context.current(name, key) : undefined;
        };
      }
      return invalid();
    }
    return { condition: walk(raw, 1), nodes: [...nodes] };
  }
  return { time, compile };
}

export function firstMatching(condition: Condition | undefined, context: ConditionContext, minimum: number, end: number): number | null {
  if (minimum > context.now || minimum >= end) return null;
  if (!condition) return minimum;
  const boundaries = new Set([minimum]);
  const test = condition(context, boundaries);
  for (const point of [...boundaries].filter(at => at >= minimum && at < end && at <= context.now).sort((a, b) => a - b)) {
    if (test(point) === true) return point;
  }
  return null;
}
