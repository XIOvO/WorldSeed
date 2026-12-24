import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { STORY_FLAGS_INGEST, STORY_FLAGS_V1, type FlagBinding, type FlagChange, type FlagDefinition, type FlagValue, type StoryFlagsV1 } from "../../sdk/services/story-rules.ts";
import { parseStoryTime } from "../../sdk/services/story.ts";

type State = { cursor: number; history: Record<string, FlagChange[]> };
const validId = (id: unknown) => typeof id === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(id) && id !== "constructor";
function invalid(): never { throw Error("story_flag_config_invalid"); }
function scalar(value: unknown): value is FlagValue {
  return typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)
    || typeof value === "string" && value.length > 0 && value.length <= 120;
}
function accepts(def: FlagDefinition, value: unknown): value is FlagValue {
  if (!scalar(value)) return false;
  return def.kind === "enum" ? typeof value === "string" && def.values.includes(value) : typeof value === def.kind;
}

export const storyFlags: PluginModule = {
  id: "story-flags", version: "1.0.0", inject: [DOMAIN_REGISTRY], provides: [STORY_FLAGS_V1],
  apply(ctx, config) {
    const row = object(config);
    if (!Array.isArray(row.definitions) || !Array.isArray(row.bindings) || row.definitions.length > 256 || row.bindings.length > 512) invalid();
    const definitions = new Map<string, FlagDefinition>();
    for (const input of row.definitions) {
      const def = object(input) as unknown as FlagDefinition;
      if (!validId(def.id) || definitions.has(def.id) || !["boolean", "number", "enum"].includes(def.kind)) invalid();
      if (def.kind === "enum" && (!Array.isArray(def.values) || !def.values.length || def.values.length > 64 ||
        new Set(def.values).size !== def.values.length || def.values.some(value => typeof value !== "string" || !scalar(value)))) invalid();
      if (def.initial !== undefined && !accepts(def, def.initial)) invalid();
      definitions.set(def.id, def);
    }
    const bindings = new Map<string, FlagBinding[]>();
    for (const input of row.bindings) {
      const binding = object(input) as unknown as FlagBinding;
      const def = definitions.get(binding.flag);
      if (!def || !accepts(def, binding.value) || typeof binding.event !== "string" ||
          !/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(binding.event) || binding.event.startsWith("flags.")) invalid();
      if (binding.where !== undefined && Object.values(object(binding.where)).some(value => !scalar(value))) invalid();
      const items = bindings.get(binding.event) ?? [];
      if (items.some(item => item.flag === binding.flag &&
          !Object.entries(item.where ?? {}).some(([key, value]) => Object.hasOwn(binding.where ?? {}, key) && binding.where![key] !== value))) invalid();
      items.push(binding);
      bindings.set(binding.event, items);
    }

    const domain = domainRegistry(ctx).register({
      namespace: "flags", initial: { cursor: 0, history: {} },
      commands: {
        [STORY_FLAGS_INGEST](raw, input) {
          const state = raw as unknown as State;
          if (!Array.isArray(input) || input.length < 1 || input.length > 32) throw Error("flag_batch_invalid");
          let cursor = state.cursor;
          const changes: Record<string, FlagChange[]> = {};
          for (const item of input) {
            const { sequence, type, payload, at } = object(item);
            if (typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence <= cursor || typeof type !== "string" ||
                typeof at !== "string" || !bindings.has(type)) throw Error("flag_source_invalid");
            const stamp = parseStoryTime(at);
            cursor = sequence;
            const fields = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
            for (const rule of bindings.get(type)!) {
              const threshold=(rule as FlagBinding & {notBefore?:string}).notBefore;
              if(threshold && stamp<parseStoryTime(threshold)) continue;
              if (!Object.entries(rule.where ?? {}).every(([key, value]) => Object.hasOwn(fields, key) && fields[key] === value)) continue;
              const previous = changes[rule.flag]?.at(-1) ?? state.history[rule.flag]?.at(-1);
              if (previous && stamp < parseStoryTime(previous.at)) throw Error("flag_time_regressed");
              if ((previous?.value ?? definitions.get(rule.flag)!.initial) === rule.value) continue;
              (changes[rule.flag] ??= []).push({ value: rule.value, at, sourceEventId: sequence, revision: (previous?.revision ?? 0) + 1 });
            }
          }
          return [{ type: "flags.ingested", payload: { cursor, changes } as unknown as Json }];
        },
      },
      reducers: {
        "flags.ingested"(raw, payload) {
          const { history } = raw as unknown as State;
          const batch = payload as unknown as { cursor: number; changes: State["history"] };
          const next = { ...history };
          for (const [key, values] of Object.entries(batch.changes)) next[key] = [...(next[key] ?? []), ...values];
          return { cursor: batch.cursor, history: next } as unknown as Json;
        },
      },
    });
    ctx.effect(() => domain.dispose);
    ctx.provide(STORY_FLAGS_V1, {
      cursor: () => (domain.read() as unknown as State).cursor,
      handles: type => bindings.has(type),
      definition: id => structuredClone(definitions.get(id)),
      changes(id) {
        if (!definitions.has(id)) throw Error("story_flag_unknown");
        return (domain.read() as unknown as State).history[id] ?? [];
      },
    } satisfies StoryFlagsV1);
  },
};
