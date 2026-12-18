import { PERCEPTION_V1, projectObservation, type PerceptionV1 } from "../../sdk/services/perception.ts";
import { object, type PluginModule } from "../../sdk/index.ts";
import { normalizeAgentObservation } from "../../sdk/services/agent.ts";
import { CONTEXT_ORDER_V1, ORDERED_CONTEXT_V1, type ContextOrderV1, type OrderedContextV1 } from "../../sdk/services/context-order.ts";
import { CONTEXT_V1, type ContextFragment, type ContextQuery, type ContextSourceBinding, type ContextSourceV1, type ContextV1 } from "../../sdk/services/context.ts";

interface Row { source: string; fragment: ContextFragment; line: string; }
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const rank = { stable: 0, "long-term": 1, dynamic: 2 };
const order = (a: Row, b: Row) => rank[a.fragment.stability] - rank[b.fragment.stability] || compare(a.source, b.source) || compare(a.fragment.id, b.fragment.id);
const header = '{"format":"world.context.v1"}\n';
function row(source: string, f: ContextFragment): Row {
  if (!f || typeof f.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(f.id) || typeof f.revision !== "string" || !f.revision.trim() || f.revision.length > 160 || !Object.hasOwn(rank, f.stability) || !Number.isInteger(f.priority) || f.priority < 0 || f.priority > 100 || typeof f.required !== "boolean" || typeof f.text !== "string" || !f.text.trim() || f.text.length > 16_000 || !f.audience || (f.audience.kind !== "public" && (f.audience.kind !== "actor" || typeof f.audience.actorId !== "string" || !f.audience.actorId.trim() || f.audience.actorId.length > 160))) throw Error("context_fragment_invalid");
  const fragment: ContextFragment = { id: f.id, revision: f.revision, audience: f.audience.kind === "public" ? { kind: "public" } : { kind: "actor", actorId: f.audience.actorId }, stability: f.stability, priority: f.priority, required: f.required, text: f.text };
  return { source, fragment, line: JSON.stringify({ source, id: fragment.id, revision: fragment.revision, audience: fragment.audience, stability: fragment.stability, text: fragment.text }) + "\n" };
}
function choose(rows: Row[], budget: number) {
  const required = rows.filter(r => r.fragment.required);
  let left = budget - required.reduce((n, r) => n + r.line.length, 0);
  if (left < 0) throw Error("context_budget_required");
  const selected = [...required];
  for (const r of rows.filter(r => !r.fragment.required).sort((a, b) => b.fragment.priority - a.fragment.priority || order(a, b))) {
    if (r.line.length <= left) { selected.push(r); left -= r.line.length; }
  }
  selected.sort(order);
  return { selected, text: selected.map(r => r.line).join(""), omitted: rows.length - selected.length };
}

/** Explicit Cordis dependency list; no new registry or world-specific branches. */
export function contextBuilder(bindings: readonly ContextSourceBinding[], perceived = false, orderedSource?: string): PluginModule {
  const sources = bindings.map(b => ({ service: b.service, scope: b.scope }));
  if (orderedSource !== undefined && !sources.some(s => s.service === orderedSource && s.scope === "actor")) throw Error("context_order_source_invalid");
  return { id: orderedSource ? "context-builder-ordered" : "context-builder", version: "1.0.0",
    inject: [...sources.map(s => s.service), ...(perceived ? [PERCEPTION_V1] : []), ...(orderedSource ? [CONTEXT_ORDER_V1] : [])],
    provides: orderedSource ? [CONTEXT_V1, ORDERED_CONTEXT_V1] : [CONTEXT_V1], apply(ctx, config) {
    const perception = perceived ? ctx.get(PERCEPTION_V1) as PerceptionV1 : undefined;
    const settings = object(config);
    if (sources.length > 32 || new Set(sources.map(s => s.service)).size !== sources.length || sources.some(s => !/^world\.context-source\.[a-z0-9-]+\.v1$/.test(s.service) || (s.scope !== "public" && s.scope !== "actor")) || JSON.stringify(settings.sources) !== JSON.stringify(sources)) throw Error("context_sources_invalid");
    const budget = (key: string, fallback: number, max: number) => {
      const value = settings[key] ?? fallback;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) throw Error("context_budget_invalid");
      return value;
    };
    const publicBudget = budget("publicChars", 12_000, 40_000), actorBudget = budget("actorChars", 20_000, 40_000), dynamicBudget = budget("dynamicChars", 110_000, 160_000);
    if (publicBudget + actorBudget + dynamicBudget + header.length > 180_000) throw Error("context_budget_invalid");
    const resolved = sources.map(s => ({ ...s, source: ctx.get(s.service) as ContextSourceV1 }));
    function collect(...[observation, actions]: Parameters<ContextV1["build"]>) {
      const raw = normalizeAgentObservation(observation);
      const input = perception ? projectObservation(perception.view(raw.self.id), raw) : raw;
      const projectedActions = actions.map(a => ({ id: a.id, description: a.description, fields: a.fields.map(f => ({ name: f.name, description: f.description, maxLength: f.maxLength })) }));
      // Mandatory current input is reserved first; optional fragments cannot displace it.
      const tail = JSON.stringify({ observation: { self: { id: input.self.id }, scene: input.scene, playerText: input.playerText, recentPublicDialogue: input.recentPublicDialogue, provisionalDialogue: input.provisionalDialogue }, actions: projectedActions }) + "\n";
      const rows: Row[] = [];
      if (input.self.profile.trim()) rows.push(row("observation", { id: "legacy-profile", revision: "1", audience: { kind: "actor", actorId: input.self.id }, stability: "stable", priority: 100, required: true, text: input.self.profile }));
      for (const entry of resolved) {
        const query: ContextQuery = entry.scope === "public" ? { scope: "public" } : { scope: "actor", actorId: input.self.id, location: input.scene.location, visibleCharacterIds: [...input.scene.visibleCharacterIds], playerText: input.playerText };
        let fragments: readonly ContextFragment[];
        try { fragments = entry.source.read(query); } catch { throw Error("context_source_failed"); }
        if (!Array.isArray(fragments) || fragments.length > 128) throw Error("context_source_invalid");
        const seen = new Set<string>();
        for (const fragment of fragments) {
          const r = row(entry.service, fragment);
          if (r.fragment.audience.kind !== entry.scope) throw Error("context_audience_invalid");
          if (r.fragment.audience.kind === "actor" && r.fragment.audience.actorId !== input.self.id) continue;
          if (seen.has(r.fragment.id)) throw Error("context_duplicate_fragment");
          seen.add(r.fragment.id); rows.push(r);
        }
      }
      const stable = rows.filter(r => r.fragment.stability !== "dynamic");
      const pub = choose(stable.filter(r => r.fragment.audience.kind === "public"), publicBudget);
      const actor = choose(stable.filter(r => r.fragment.audience.kind === "actor"), actorBudget);
      const dynamic = choose(rows.filter(r => r.fragment.stability === "dynamic"), dynamicBudget - tail.length);
      const publicPrefix = header + pub.text, stablePrefix = publicPrefix + actor.text;
      const built = { publicPrefix, stablePrefix, prompt: stablePrefix + dynamic.text + tail, omitted: pub.omitted + actor.omitted + dynamic.omitted };
      return { built, input, tail, rows: dynamic.selected };
    }
    ctx.provide(CONTEXT_V1, { build: (...args) => collect(...args).built } satisfies ContextV1);
    if (orderedSource) {
      const ranker = ctx.get(CONTEXT_ORDER_V1) as ContextOrderV1;
      ctx.provide(ORDERED_CONTEXT_V1, { prepare(...args) {
        // Finish synchronous reads while the vector snapshot is still active.
        const { built, input, tail, rows } = collect(...args);
        const slots = rows.filter(r => r.source === orderedSource);
        return async signal => {
          if (signal?.aborted) throw Error("context_order_cancelled");
          if (slots.length < 2) return built.prompt;
          const indices = await ranker.order(input.self.id, input.playerText, slots.map(r => r.fragment.text), signal);
          if (signal?.aborted) throw Error("context_order_cancelled");
          if (!Array.isArray(indices) || indices.length !== slots.length || new Set(indices).size !== slots.length ||
              !Array.from(indices).every(i => Number.isInteger(i) && i >= 0 && i < slots.length)) return built.prompt;
          let next = 0;
          return built.stablePrefix + rows.map(r => r.source === orderedSource ? slots[indices[next++]].line : r.line).join("") + tail;
        };
      } } satisfies OrderedContextV1);
    }
  } };
}
