import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { GM_V1, type GmV1, type Opportunity, type OpportunityProviderV1, type ScheduledOpportunity } from "../../sdk/services/gm.ts";
import { GM_QUEUE_V1, type GmQueueV1, type QueuedOpportunity } from "../../sdk/services/gm-queue.ts";

const commandPattern = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
const validSecond = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
function validOpportunity(op: Opportunity) {
  return op && typeof op.id === "string" && op.id.length <= 160 && /^[a-zA-Z0-9_.:-]+$/.test(op.id)
    && validSecond(op.opens) && validSecond(op.expires) && op.expires > op.opens
    && Number.isSafeInteger(op.priority) && ["foreground", "background"].includes(op.scope) && op.payload !== undefined;
}

export function gmPlugin(services: readonly string[]): PluginModule {
  return { id: "gm", version: "1.0.0", inject: [DOMAIN_REGISTRY, ...services], provides: [GM_V1, GM_QUEUE_V1], apply(ctx, config) {
    const { initialSecond, providers } = object(config);
    if (!validSecond(initialSecond) || initialSecond >= 86400 || JSON.stringify(providers) !== JSON.stringify(services)
      || new Set(services).size !== services.length || services.some(s => !/^world\.opportunity\.[a-z0-9-]+\.v1$/.test(s))) throw Error("gm_config_invalid");
    const bindings = new Map(services.map(name => [name, ctx.get(name) as OpportunityProviderV1]));
    for (const p of bindings.values()) {
      if (!p || !commandPattern.test(p.command) || /^(gm|clock|evidence)\./.test(p.command) || !Array.isArray(p.eventTypes)
        || p.eventTypes.some(t => !commandPattern.test(t) || /^(gm|evidence)\./.test(t)) || typeof p.collect !== "function" || typeof p.decide !== "function") throw Error("gm_provider_invalid");
    }
    type State = { cursor: number; queue: QueuedOpportunity[]; resolved: Record<string, string> };
    const key = (op: ScheduledOpportunity) => `${op.provider}:${op.id}`;
    const json = (value: State): Json => ({ ...value, queue: value.queue.map(op => ({ ...op })) });
    function read(value: Json): State {
      const stored = value as unknown as State & { pending?: ScheduledOpportunity | null };
      // V0.1's single pending item is already ingested, even if it never ran.
      if (stored.queue) return stored;
      return { cursor: stored.pending?.source ?? stored.cursor, resolved: stored.resolved,
        queue: stored.pending ? [{ ...stored.pending, attempts: 0 }] : [] };
    }
    const knownKeys = (state: State) => new Set([...Object.keys(state.resolved), ...state.queue.map(key)]);
    const matches = (op: QueuedOpportunity, p: Record<string, Json>) => op.source === p.source && op.id === p.id && op.provider === p.provider;
    const domain = domainRegistry(ctx).register({ namespace: "gm", initial: { cursor: 0, queue: [], resolved: {} }, commands: {
      "gm.ingest": (s, p) => {
        const state = read(s), { source, candidates } = object(p), known = knownKeys(state);
        if (!validSecond(source) || source <= state.cursor || !Array.isArray(candidates)) throw Error("gm_ingest_invalid");
        for (const op of candidates as unknown as ScheduledOpportunity[]) {
          if (!validOpportunity(op) || op.source !== source || !bindings.has(op.provider) || known.has(key(op))) throw Error("gm_ingest_invalid");
          known.add(key(op));
        }
        return [{ type: "gm.ingested", payload: p }];
      },
      "gm.finish": (s, p) => {
        const result = object(p);
        if (!read(s).queue.some(op => matches(op, result)) || !["completed", "declined", "expired"].includes(String(result.outcome))) throw Error("gm_finish_invalid");
        return [{ type: "gm.finished", payload: p }];
      },
      "gm.defer": (s, p) => {
        if (!read(s).queue.some(op => matches(op, object(p)))) throw Error("gm_defer_invalid");
        return [{ type: "gm.deferred", payload: p }];
      },
    }, reducers: {
      "gm.ingested": (s, p) => {
        const state = read(s), { source, candidates } = object(p);
        return json({ ...state, cursor: Number(source), queue: [...state.queue, ...(candidates as unknown as ScheduledOpportunity[]).map(op => ({ ...op, attempts: 0 }))] });
      },
      "gm.finished": (s, p) => {
        const state = read(s), result = object(p), op = state.queue.find(item => matches(item, result))!;
        return json({ ...state, queue: state.queue.filter(item => item !== op), resolved: { ...state.resolved, [key(op)]: String(result.outcome) } });
      },
      "gm.deferred": (s, p) => {
        const state = read(s), result = object(p);
        return json({ ...state, queue: state.queue.map(op => matches(op, result) ? { ...op, attempts: op.attempts + 1 } : op) });
      },
    } });
    ctx.effect(() => domain.dispose);
    const service: GmQueueV1 = {
      initialSecond,
      cursor: () => read(domain.read()).cursor,
      queued: () => read(domain.read()).queue,
      provider(name) { const p = bindings.get(name); if (!p) throw Error("gm_provider_missing"); return p; },
      handles: type => [...bindings.values()].some(p => p.eventTypes.includes(type)),
      candidates(trigger) {
        const known = knownKeys(read(domain.read()));
        const options: ScheduledOpportunity[] = [];
        for (const [name, p] of bindings) {
          if (!p.eventTypes.includes(trigger.event.type)) continue;
          const offered = p.collect(structuredClone(trigger));
          if (!Array.isArray(offered) || offered.length > 32) throw Error("gm_offers_invalid");
          for (const op of offered as readonly Opportunity[]) {
            if (!validOpportunity(op)) throw Error("gm_offer_invalid");
            const scheduled = { ...structuredClone(op), provider: name, source: trigger.event.sequence };
            if (op.priority <= 0 || op.opens > trigger.now || trigger.now >= op.expires || known.has(key(scheduled))) continue;
            options.push(scheduled);
            known.add(key(scheduled));
          }
        }
        return options.sort((a, b) => b.priority - a.priority || a.expires - b.expires || a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id));
      },
    };
    ctx.provide(GM_QUEUE_V1, service);
    ctx.provide(GM_V1, { ...service, pending: () => service.queued()[0] ?? null, select: trigger => service.candidates(trigger)[0] } satisfies GmV1);
  } };
}
