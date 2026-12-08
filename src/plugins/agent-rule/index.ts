import { object, string, type PluginModule } from "../../sdk/index.ts";
import { AGENT_V1, normalizeAgentObservation, normalizeAgentCandidate, type AgentV1 } from "../../sdk/services/agent.ts";

/** No-model provider. Configuration belongs to the world, not the kernel. */
export const ruleAgent: PluginModule = {
  id: "agent-rule", version: "1.0.0", inject: [], provides: [AGENT_V1],
  apply(ctx, config) {
    const replies = object(object(config).replies);
    for (const reply of Object.values(replies)) {
      if (string(reply).length > 2000) throw new Error("agent_reply_too_long");
    }
    const service: AgentV1 = {
      async decide(observation, signal) {
        signal?.throwIfAborted();
        const input = normalizeAgentObservation(observation);
        if (!Object.hasOwn(replies, input.self.id)) throw new Error("agent_character_unavailable");
        const text = string(replies[input.self.id]);
        signal?.throwIfAborted();
        return normalizeAgentCandidate({ kind: "speak", text });
      },
    };
    ctx.provide(AGENT_V1, service);
  },
};
