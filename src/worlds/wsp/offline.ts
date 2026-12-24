import {mockTypedDecision} from "../../plugins/typed-decision-mock/index.ts";
import {DECISION_V1,type DecisionV1} from "../../sdk/services/turn.ts";
import {runtimeProfile} from "./runtime.ts";
import {withKnowledge} from "./knowledge.ts";
import {CONTEXT_V1,type ContextV1,type BuiltContext} from "../../sdk/services/context.ts";
import type {Pack} from "./format.ts";

export function offlineProfile(pack:Pack,preset:string,onPrompt?:(actor:string,context:BuiltContext)=>void){
  const decide:DecisionV1["decide"]=async observation=>({
  capability:"dialogue.speak.v1",args:{text:observation.self.id+"：我听到了。"}
  });
  return runtimeProfile(pack,preset,{module:{id:"wsp-offline-dialogue",version:"1.0.0",inject:[CONTEXT_V1],provides:[DECISION_V1],
    apply(ctx){
      const builder=ctx.get(CONTEXT_V1) as ContextV1;
      ctx.provide(DECISION_V1,{decide:(observation,actions,signal)=>{
        const context=withKnowledge(pack,preset,observation,builder.build(observation,actions));
        onPrompt?.(observation.self.id,context);
        return decide(observation,actions,signal);
      }} satisfies DecisionV1);
    }},config:null},
    {module:mockTypedDecision(()=>{throw Error("wsp_explicit_only");}),config:null});
}
