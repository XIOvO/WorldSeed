import type { OpeningForm } from "../../sdk/services/opening.ts";
import { parseStoryTime, type StoryFactRef, type StoryFactsServiceName, type StoryNode } from "../../sdk/services/story.ts";
import type { Anchor, Condition, conditionCompiler } from "./conditions.ts";

export interface CompiledNode extends Omit<StoryNode, "opens" | "closes"> {
  start: number; end: number; order: number;
  window?: { start: Anchor; end?: Anchor };
  condition?: Condition;
}

export function invalid(): never { throw Error("story_catalog_invalid"); }
export function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(value) || value === "constructor") return invalid();
  return value;
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}

function array(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) return invalid();
  return value;
}

export function validFactsService(value: unknown): value is StoryFactsServiceName {
  return typeof value === "string" && /^world\.story-facts\.[a-z][a-z0-9-]*\.v1$/.test(value);
}

export function compileStory(raw: unknown, opening: OpeningForm, bindings: readonly StoryFactsServiceName[], compiler?: ReturnType<typeof conditionCompiler>) {
  const form = new Map(opening.fields.map(field => [field.id, field]));
  const providers = new Set(bindings);
  function fact(value: unknown): StoryFactRef {
    const { service, id } = record(value);
    if (!validFactsService(service) || !providers.has(service)) return invalid();
    return { service, id: identifier(id) };
  }

  const byId = new Map<string, CompiledNode>();
  const children = new Map<string, CompiledNode[]>();
  const unprocessed = new Map<string, number>();
  for (const value of array(raw, 4096)) {
    const row = record(value);
    const id = identifier(row.id);
    if (byId.has(id) || Object.keys(row).some(key => !["id", "opens", "closes", "openingAnswers", "after", "requires", "history", "completion", ...(compiler ? ["when"] : [])].includes(key))) invalid();
    const window = compiler ? { start: compiler.time(row.opens), end: row.closes === undefined ? undefined : compiler.time(row.closes) } : undefined;
    if (!compiler && (typeof row.opens !== "string" || (row.closes !== undefined && typeof row.closes !== "string"))) return invalid();
    const start = window ? 0 : parseStoryTime(row.opens as string);
    const end = window || row.closes === undefined ? Infinity : parseStoryTime(row.closes as string);
    if (end <= start) invalid();
    const after = array(row.after ?? [], 32).map(identifier);
    if (new Set(after).size !== after.length) invalid();
    const openingAnswers = Object.fromEntries(Object.entries(record(row.openingAnswers ?? {})).map(([key, answer]) => {
      const field = form.get(key);
      if (!field || typeof answer !== "string" || !answer.trim() ||
          (field.kind === "choice" ? !field.options.some(option => option.id === answer) : answer.length > field.maxLength)) return invalid();
      return [key, answer];
    }));
    const expression = row.when === undefined ? undefined : compiler!.compile(row.when);
    const parents = new Set([...after, ...(expression?.nodes ?? [])]);
    const node: CompiledNode = {
      id, start, end, order: -1, window, condition: expression?.condition,
      after, openingAnswers, requires: array(row.requires ?? [], 32).map(fact),
      history: row.history === undefined ? undefined : fact(row.history),
      completion: row.completion === undefined ? undefined : fact(row.completion),
    };
    byId.set(id, node);
    unprocessed.set(id, parents.size);
    for (const parent of parents) {
      const rows = children.get(parent) ?? [];
      rows.push(node);
      children.set(parent, rows);
    }
  }
  if (!byId.size || [...children.keys()].some(id => !byId.has(id))) invalid();
  const ordered = [...byId.values()].filter(node => unprocessed.get(node.id) === 0);
  for (let index = 0; index < ordered.length; index++) {
    const node = ordered[index];
    node.order = index;
    for (const child of children.get(node.id) ?? []) {
      const count = unprocessed.get(child.id)! - 1;
      unprocessed.set(child.id, count);
      if (count === 0) ordered.push(child);
    }
  }
  if (ordered.length !== byId.size) invalid();
  return { byId, ordered, byStart: [...ordered].sort((a, b) => a.start - b.start || a.order - b.order) };
}
