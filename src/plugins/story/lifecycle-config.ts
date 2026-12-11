import { object, string, type Json } from "../../sdk/index.ts";
import { parseStoryTime } from "../../sdk/services/story.ts";
import { identifier } from "./catalog.ts";

const effects = ["activate", "wait", "defer", "resolve", "invalidate"];

export function compileLifecycle(readiness: string, config: Json) {
  const settings = object(config);
  if (settings.readiness !== readiness ||
      !Array.isArray(settings.nodes) || !settings.nodes.length || settings.nodes.length > 256) throw Error("story_lifecycle_config_invalid");
  const definitions = new Map(settings.nodes.map(value => {
    const row = object(value), id = identifier(row.id), deadline = parseStoryTime(string(row.deadline));
    if (typeof row.attempts !== "number" || !Number.isInteger(row.attempts) || row.attempts < 1 || row.attempts > 8 ||
        !Array.isArray(row.effects) || row.effects.length > 32) throw Error("story_lifecycle_config_invalid");
    const rules = row.effects.map(value => {
      const rule = object(value), event = string(rule.event), effect = string(rule.effect);
      if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(event) || /^(story|story-life|gm|flags)\./.test(event) ||
          !effects.includes(effect)) throw Error("story_lifecycle_config_invalid");
      const entity = identifier(rule.entity);
      const results = rule.results === undefined ? {} : object(rule.results);
      for (const [key, summary] of Object.entries(results)) {
        identifier(key);
        if (string(summary).length > 400) throw Error("story_lifecycle_config_invalid");
      }
      if ((effect === "resolve" || effect === "invalidate") && !Object.keys(results).length) throw Error("story_lifecycle_config_invalid");
      return { event, effect, entity, results };
    });
    if (new Set(rules.map(rule => `${rule.event}:${rule.entity}`)).size !== rules.length) throw Error("story_lifecycle_config_invalid");
    return [id, { id, deadline, attempts: row.attempts, conditionId: identifier(row.condition), rules }] as const;
  }));
  if (definitions.size !== settings.nodes.length) throw Error("story_lifecycle_config_invalid");
  const bound = [...definitions.values()].flatMap(row => row.rules.map(rule => ({ row, rule })));
  const bindings = new Map<string, typeof bound>();
  for (const binding of bound) {
    const group = bindings.get(binding.rule.event);
    if (group) group.push(binding);
    else bindings.set(binding.rule.event, [binding]);
  }
  const outcomes = new Map<string, { id: string; key: string }>();
  for (const { row, rule } of bound) {
    for (const key of Object.keys(rule.results)) {
      const ref = identifier(`${row.id}-${key}`);
      const previous = outcomes.get(ref);
      if (previous && (previous.id !== row.id || previous.key !== key)) throw Error("story_lifecycle_config_invalid");
      outcomes.set(ref, { id: row.id, key });
    }
  }
  return { definitions, bindings, outcomes };
}
