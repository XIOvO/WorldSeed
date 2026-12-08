import { DOMAIN_REGISTRY, domainRegistry, object, type Json, type PluginModule } from "../../sdk/index.ts";
import { GM_V1, type GmV1, type Opportunity, type OpportunityProviderV1, type ScheduledOpportunity } from "../../sdk/services/gm.ts";

const commandPattern = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
const validSecond = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
function validOpportunity(op: Opportunity) {
  return op && typeof op.id === "string" && op.id.length <= 160 && /^[a-zA-Z0-9_.:-]+$/.test(op.id)
    && validSecond(op.opens) && validSecond(op.expires) && op.expires > op.opens
    && Number.isSafeInteger(op.priority) && ["foreground", "background"].includes(op.scope) && op.payload !== undefined;
}

export function gmPlugin(services: readonly string[]): PluginModule {
  return { id: "gm", version: "1.0.0", inject: [DOMAIN_REGISTRY, ...services], provides: [GM_V1], apply(ctx, config) {
    const { initialSecond, providers } = object(config);
    if (!validSecond(initialSecond) || initialSecond >= 86400 || JSON.stringify(providers) !== JSON.stringify(services)
      || new Set(services).size !== services.length || services.some(s => !/^world\.opportunity\.[a-z0-9-]+\.v1$/.test(s))) throw Error("gm_config_invalid");
    const bindings = new Map(services.map(name => [name, ctx.get(name) as OpportunityProviderV1]));
    for (const p of bindings.values()) {
      if (!p || !commandPattern.test(p.command) || /^(gm|clock|evidence)\./.test(p.command) || !Array.isArray(p.eventTypes)
        || p.eventTypes.some(t => !commandPattern.test(t) || /^(gm|evidence)\./.test(t)) || typeof p.collect !== "function" || typeof p.decide !== "function") throw Error("gm_provider_invalid");
    }
    type State = { cursor: number; pending: ScheduledOpportunity | null; resolved: Record<string, string> };
    const read = (state: Json) => state as unknown as State;
    const domain = domainRegistry(ctx).register({ namespace: "gm", initial: { cursor: 0, pending: null, resolved: {} }, commands: {
      "gm.schedule": (s, p) => {
        const state = read(s), op = p as unknown as ScheduledOpportunity;
        if (state.pending || !validOpportunity(op) || !bindings.has(op.provider) || !validSecond(op.source)
          || op.source <= state.cursor || Object.hasOwn(state.resolved, `${op.provider}:${op.id}`)) throw Error("gm_schedule_invalid");
        return [{ type: "gm.scheduled", payload: p }];
      },
      "gm.finish": (s, p) => {
        const { pending } = read(s), result = object(p);
        if (!pending || result.source !== pending.source || result.id !== pending.id
          || !["completed", "declined", "expired"].includes(String(result.outcome))) throw Error("gm_finish_invalid");
        return [{ type: "gm.finished", payload: p }];
      },
      "gm.skip": (s, p) => {
        const state = read(s), { source } = object(p);
        if (state.pending || !validSecond(source) || source <= state.cursor) throw Error("gm_skip_invalid");
        return [{ type: "gm.skipped", payload: p }];
      },
    }, reducers: {
      "gm.scheduled": (s, p) => ({ ...object(s), pending: p }),
      "gm.finished": (s, p) => {
        const state = read(s), op = state.pending!;
        return { cursor: op.source, pending: null, resolved: { ...state.resolved, [`${op.provider}:${op.id}`]: String(object(p).outcome) } };
      },
      "gm.skipped": (s, p) => ({ ...object(s), cursor: object(p).source }),
    } });
    ctx.effect(() => domain.dispose);
    ctx.provide(GM_V1, {
      initialSecond,
      cursor: () => read(domain.read()).cursor,
      pending: () => read(domain.read()).pending,
      provider(name) { const p = bindings.get(name); if (!p) throw Error("gm_provider_missing"); return p; },
      handles: type => [...bindings.values()].some(p => p.eventTypes.includes(type)),
      select(trigger) {
        const state = read(domain.read());
        const options: ScheduledOpportunity[] = [];
        for (const [name, p] of bindings) {
          if (!p.eventTypes.includes(trigger.event.type)) continue;
          const offered = p.collect(structuredClone(trigger));
          if (!Array.isArray(offered) || offered.length > 32) throw Error("gm_offers_invalid");
          for (const op of offered as readonly Opportunity[]) {
            if (!validOpportunity(op)) throw Error("gm_offer_invalid");
            if (op.priority > 0 && op.opens <= trigger.now && trigger.now < op.expires && !Object.hasOwn(state.resolved, `${name}:${op.id}`)) {
              options.push({ ...structuredClone(op), provider: name, source: trigger.event.sequence });
            }
          }
        }
        return options.sort((a, b) => b.priority - a.priority || a.expires - b.expires || a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id))[0];
      },
    } satisfies GmV1);
  } };
}
