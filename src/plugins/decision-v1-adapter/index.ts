import { object, string, type PluginModule } from "../../sdk/index.ts";
import { AGENT_V1, normalizeAgentCandidate, type AgentV1 } from "../../sdk/services/agent.ts";
import { DECISION_V1, type DecisionV1 } from "../../sdk/services/turn.ts";

/** Legacy speech-only provider compatibility; generic providers implement DecisionV1 directly. */
export const decisionAdapter: PluginModule = {
  id: "decision-v1-adapter", version: "1.0.0", inject: [AGENT_V1], provides: [DECISION_V1],
  apply(ctx) {
    const agent = ctx.get(AGENT_V1) as AgentV1;
    const service: DecisionV1 = { async decide(observation, actions, signal) {
      if (!actions.some(action => action.id === "dialogue.speak.v1")) throw Error("action_unavailable");
      const result = normalizeAgentCandidate(await agent.decide(observation, signal));
      return { capability: "dialogue.speak.v1", args: { text: result.text } };
    } };
    ctx.provide(DECISION_V1, service);
  },
};

/** No-model companion behavior is authored, never inferred from a generic speech reply. */
export const ruleInvitationDecision:PluginModule={id:"decision-v1-adapter",version:"2.0.0",inject:[AGENT_V1],provides:[DECISION_V1],apply(ctx,config){
  const agent=ctx.get(AGENT_V1) as AgentV1,choices=object(config);
  for(const value of Object.values(choices)){const v=object(value);if(typeof v.accepted!=="boolean"||string(v.text).length>2000)throw Error("invitation_rule_invalid");}
  ctx.provide(DECISION_V1,{async decide(observation,actions,signal){
    signal?.throwIfAborted();
    if(actions.some(a=>a.id==="travel.accept.v1")&&actions.some(a=>a.id==="travel.refuse.v1")){
      const choice=Object.hasOwn(choices,observation.self.id)?object(choices[observation.self.id]):null;
      if(!choice)throw Error("invitation_rule_unavailable");return {capability:choice.accepted?"travel.accept.v1":"travel.refuse.v1",args:{text:string(choice.text)}};
    }
    if(!actions.some(a=>a.id==="dialogue.speak.v1"))throw Error("action_unavailable");
    return {capability:"dialogue.speak.v1",args:{text:normalizeAgentCandidate(await agent.decide(observation,signal)).text}};
  }} satisfies DecisionV1);
}};
