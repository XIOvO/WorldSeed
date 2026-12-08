import { object, type PluginModule } from "../../sdk/index.ts";
import { normalizeAgentObservation } from "../../sdk/services/agent.ts";
import { DECISION_V1, SCENE_V1, TURN_V1, validateChoice, type ActionCapability, type DecisionV1, type SceneV1, type TurnV1 } from "../../sdk/services/turn.ts";

/** Configuration binds explicit Cordis services, not a separate plugin registry. */
export function turnCoordinator(names: readonly string[]): PluginModule {
  const services = [...names];
  return { id: "turn-coordinator", version: "1.0.0", inject: [DECISION_V1, SCENE_V1, ...services], provides: [TURN_V1],
    apply(ctx, config) {
      if (JSON.stringify(object(config).capabilities) !== JSON.stringify(services) || !services.length || new Set(services).size !== services.length || services.length > 16) throw Error("capability_config_invalid");
      const capabilities = services.map(name => ctx.get(name) as ActionCapability).map(capability => ({
        commandType: capability.commandType,
        descriptor: { id: capability.descriptor.id, description: capability.descriptor.description, fields: capability.descriptor.fields.map(field => ({ name: field.name, description: field.description, maxLength: field.maxLength })) },
        available: capability.available.bind(capability),
      }));
      const ids = new Set<string>(), commands = new Set<string>();
      for (const capability of capabilities) {
        const d = capability.descriptor;
        if (!/^[a-z][a-z0-9.-]*\.v[1-9][0-9]*$/.test(d.id) || !d.description || d.description.length > 500 || ids.has(d.id) || commands.has(capability.commandType) || !/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(capability.commandType) || !d.fields.length || d.fields.length > 8 || new Set(d.fields.map(f => f.name)).size !== d.fields.length || d.fields.some(f => !/^[a-z][a-z0-9-]*$/.test(f.name) || !f.description || f.description.length > 500 || !Number.isInteger(f.maxLength) || f.maxLength < 1 || f.maxLength > 4000)) throw Error("capability_invalid");
        ids.add(d.id); commands.add(capability.commandType);
      }
      const scene = ctx.get(SCENE_V1) as SceneV1;
      const decision = ctx.get(DECISION_V1) as DecisionV1;
      const service: TurnV1 = {
        capabilities: () => capabilities.slice(),
        observe: (actor, text) => normalizeAgentObservation(scene.observe(actor, text)),
        async decide(observation, actions, signal) {
          signal?.throwIfAborted();
          const result = await decision.decide(normalizeAgentObservation(observation), structuredClone(actions), signal);
          signal?.throwIfAborted();
          return validateChoice(result, actions);
        },
      };
      ctx.provide(TURN_V1, service);
    } };
}
