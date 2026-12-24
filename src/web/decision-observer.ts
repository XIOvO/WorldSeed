import type { PluginModule } from "../sdk/index.ts";
import { DECISION_V1, type DecisionV1 } from "../sdk/services/turn.ts";

type ApplyContext = Parameters<PluginModule["apply"]>[0];

/**
 * Run `mod.apply` with a context whose `provide(DECISION_V1, …)` is intercepted.
 * Used by trusted Web composition only; plugins themselves never do this.
 */
export function applyWithDecision(
  mod: PluginModule,
  ctx: ApplyContext,
  config: Parameters<PluginModule["apply"]>[1],
  intercept: (inner: DecisionV1, provide: (service: DecisionV1) => void) => void,
) {
  const origProvide = ctx.provide.bind(ctx);
  const wrapped = new Proxy(ctx, {
    get(target, prop, receiver) {
      if (prop === "provide") {
        return (name: string, service?: unknown) => {
          if (name === DECISION_V1 && service && typeof service === "object" && "decide" in service) {
            return intercept(service as DecisionV1, s => origProvide(name, s));
          }
          return origProvide(name, service);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return mod.apply(wrapped, config);
}

export interface TurnObserver {
  onStart: (actorId: string) => void;
  onEnd: (actorId: string) => void;
}

/** Report start/end of every decision so the UI can stream "thinking" progress. */
export function wrapDecisionObserver(mod: PluginModule, hooks: TurnObserver): PluginModule {
  if (!mod.provides.includes(DECISION_V1)) return mod;
  return {
    ...mod,
    apply(ctx, config) {
      applyWithDecision(mod, ctx, config, (inner, provide) => provide({
        async decide(observation, actions, signal) {
          hooks.onStart(observation.self.id);
          try {
            return await inner.decide(observation, actions, signal);
          } finally {
            hooks.onEnd(observation.self.id);
          }
        },
      }));
    },
  };
}
