import { object, type PluginModule } from "../../sdk/index.ts";
import type { ContextFragment, ContextSourceV1 } from "../../sdk/services/context.ts";

export const WORLD_CONTEXT_SOURCE = "world.context-source.world-rules.v1";

/** Public world facts/rules are configured by the world owner, never by the builder. */
export const worldContext: PluginModule = { id: "context-world", version: "1.0.0", inject: [], provides: [WORLD_CONTEXT_SOURCE], apply(ctx, config) {
  const rules = object(config).rules;
  if (!Array.isArray(rules) || rules.length > 128) throw Error("world_context_invalid");
  const fragments: ContextFragment[] = rules.map(value => {
    const r = object(value);
    if (typeof r.id !== "string" || typeof r.revision !== "string" || typeof r.text !== "string" || typeof r.priority !== "number" || typeof r.required !== "boolean") throw Error("world_context_invalid");
    return { id: r.id, revision: r.revision, audience: { kind: "public" }, stability: "stable", priority: r.priority, required: r.required, text: r.text };
  });
  const source: ContextSourceV1 = { read(query) { if (query.scope !== "public") throw Error("context_audience_invalid"); return structuredClone(fragments); } };
  ctx.provide(WORLD_CONTEXT_SOURCE, source);
} };
