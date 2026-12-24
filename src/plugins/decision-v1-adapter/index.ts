import { object, string, type PluginModule } from "../../sdk/index.ts";
import { AGENT_V1, normalizeAgentCandidate, type AgentV1 } from "../../sdk/services/agent.ts";
import { DECISION_V1, type DecisionV1 } from "../../sdk/services/turn.ts";

/** Legacy speech-only provider compatibility; generic providers implement DecisionV1 directly. */
export const decisionAdapter = makeAdapter(false);
export const offlineSocialAdapter = makeAdapter(true);
export function makeAdapter(social:boolean, observe?: (entry: {
  actor: string; input: unknown; output?: unknown; error?: string; ms: number;
}) => void):PluginModule { return {
  id: "decision-v1-adapter", version: social?"1.1.0":"1.0.0", inject: [AGENT_V1], provides: [DECISION_V1],
  apply(ctx,config) {
    const expressive = social ? object(config).expressive : [];
    const agent = ctx.get(AGENT_V1) as AgentV1;
    const service: DecisionV1 = { async decide(observation, actions, signal): ReturnType<DecisionV1["decide"]> {
      if (social) {
        signal?.throwIfAborted();
        const offered=(id:string)=>actions.some(a=>a.id===id);
        const variant=Array.isArray(expressive) && expressive.includes(observation.self.id);
        if (offered("message.sticker.v1")) {
          const last=String(JSON.parse(observation.playerText).messages.at(-1)?.[3]??"");
          if (last.includes("不用回复")) return {capability:"message.decline.v1",args:{}};
          const candidates=JSON.parse(observation.playerText).customStickers as {id:string;label:string;tags:string[]}[]|undefined;
          const match=candidates?.find(item=>[item.label,...item.tags].some(tag=>last.toLowerCase().includes(tag.toLowerCase())));
          if(match) return {capability:"message.sticker.v1",args:{id:match.id}};
          if (last.startsWith("[贴图]") || /谢谢|晚安|😊/.test(last))
            return {capability:"message.sticker.v1",args:{id:variant?"yui_happy":"yukino_smile"}};
          return {capability:"message.send.v1",args:{text:variant?"嗯嗯，收到啦！":"我看到了。"}};
        }
        if (offered("timeline.publish.v1")) {
          const day=Number(JSON.parse(observation.playerText).day);
          const updates=variant?["今天也辛苦啦。回家路上想听点轻快的歌。","明天午休有人想一起散步吗？",""]:
            ["傍晚很适合安静地读几页书。","","今天想早点休息。"];
          const text=updates[day%updates.length];
          return text?{capability:"timeline.publish.v1",args:{text}}:{capability:"timeline.skip.v1",args:{}};
        }
        if (offered("timeline.comment.v1")) {
          const entry=JSON.parse(observation.playerText);
          if (entry.own) return entry.comments.length===1 ?
            {capability:"timeline.comment.v1",args:{text:variant?"收到你的留言啦！":"谢谢你的留言。"}} :
            {capability:"timeline.skip.v1",args:{}};
          if (offered("timeline.like.v1") && !variant) return {capability:"timeline.like.v1",args:{}};
          return {capability:"timeline.comment.v1",args:{text:entry.image?"这张照片很有氛围！":"看到你的更新啦。"}};
        }
      }
      if (!actions.some(action => action.id === "dialogue.speak.v1")) throw Error("action_unavailable");
      const result = normalizeAgentCandidate(await agent.decide(observation, signal));
      return { capability: "dialogue.speak.v1", args: { text: result.text } };
    } };
    ctx.provide(DECISION_V1, !observe ? service : {
      async decide(observation, actions, signal) {
        const started = performance.now();
        const report = (result: {output?: unknown; error?: string}) => {
          try {
            observe({ actor: observation.self.id, input: {observation, actions},
              ms: performance.now() - started, ...result });
          } catch { /* Diagnostics must not affect the decision. */ }
        };
        try {
          const output = await service.decide(observation, actions, signal);
          report({output});
          return output;
        } catch (error) {
          report({error: error instanceof Error ? error.message : "decision_failed"});
          throw error;
        }
      }
    } satisfies DecisionV1);
  },
}; }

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
