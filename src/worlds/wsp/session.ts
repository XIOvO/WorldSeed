import {object,type WorldProfile} from "../../sdk/index.ts";
import {CONTEXT_V1,type ContextV1} from "../../sdk/services/context.ts";
import {DECISION_V1,type DecisionV1} from "../../sdk/services/turn.ts";
import {DAILY_GENERATOR_V3,COGNITION_REVIEW_V4,IDENTITY_AUDIT_V3,type EventDailyBrief} from "../../sdk/services/event-consumers.ts";
import type {TypedDecisionRequest} from "../../sdk/services/typed-decision.ts";
import {mockTypedDecision} from "../../plugins/typed-decision-mock/index.ts";
import {createTrace,inspectWorld} from "../../adapters/debug-panel.ts";
import {openPlayerWorld} from "../../adapters/player-world.ts";
import {runtimeProfile} from "./runtime.ts";
import {mountCif,cifSession} from "./cif.ts";
import {withKnowledge,withKnowledgeAsync} from "./knowledge.ts";
import {hybrid,review,audit,type Campaign} from "./growth.ts";
import {VECTOR_RECALL_V1,type VectorRecallV1} from "../../sdk/services/vector-recall.ts";
import {STORY_FLAGS_V1,type StoryFlagsV1} from "../../sdk/services/story-rules.ts";
import {UNIFIED_STORY_V1,type UnifiedStoryV1} from "../../sdk/services/unified-story.ts";
import type {Pack} from "./format.ts";

type Entry=WorldProfile["plugins"][number];
function local(id:string,key:string,service:object):Entry{
  return {module:{id,version:"1.0.0",inject:[],provides:[key],apply(ctx){ctx.provide(key,service);}},config:null};
}

// Use the event consumer's per-actor brief only. No raw history or other actors' notebooks.
function diary(brief:EventDailyBrief,linked=false){
  const entries=brief.evidence.flatMap(e=>{
    if(e.sourceType==="origins.remembered") return [{content:"开局前共同经历："+object(e.payload).shared,
      importance:0.8,emotions:[],cues:["共同经历"],evidenceIds:[e.id]}];
    if(e.sourceType==="wsp.chosen"){
      const p=object(e.payload);
      return [{content:"剧情 · "+p.title+"："+p.summary,importance:0.7,emotions:[],cues:["剧情"],evidenceIds:[e.id]}];
    }
    const phone=e.sourceType==="phone.posted";
    if(!phone&&e.sourceType!=="talk.spoke"&&e.sourceType!=="talk.actor-spoke") return [];
    const p=object(e.payload);
    const text=phone?"手机 · "+(p.actor??"玩家")+"："+p.text:
      "现场 · "+(p.player?"玩家："+p.player+"  ":"")+(p.character??p.actor??"角色")+"："+(p.reply??p.text??"");
    const cues=[phone?"手机":"现场"];
    if(linked&&phone) cues.push("thread-"+p.thread+"-day-"+brief.day);
    return [{content:text.slice(0,1000),importance:0.55,emotions:[],cues,evidenceIds:[e.id]}];
  }).slice(-256);
  return {entries,summary:entries.length?"当日收录 "+entries.length+" 条互动记录。":""};
}
const memory={
  generator:local("wsp-diary",DAILY_GENERATOR_V3,{fits:()=>true,async generate(b:EventDailyBrief){return diary(b);}}),
  reviewer:local("wsp-review",COGNITION_REVIEW_V4,{async assess(){return {l2:{impacts:[],knowledge:[]},identityImpacts:[]};},
    async revise(){return [];},async proposeIdentityBatch(){return [];}}),
  auditor:local("wsp-audit",IDENTITY_AUDIT_V3,{async auditBatch(){throw Error("wsp_identity_locked");}})
};

// Narrow offline grammar. Match only a unique currently advertised capability and option.
function interpret({state,questions}:TypedDecisionRequest){
  const input=String(object(state).input).trim().replace(/[。！!]$/,"");
  const move=input.match(/^(?:我想|我要|我)?(?:前往|走到|去|到)\s*(.+)$/u);
  const wait=/^(?:我想|我要|我)?(?:等待|等|休息)\s*[1-9]\d{0,4}\s*(?:小时|分钟|秒钟|秒)$/u.test(input);
  const choice=input.match(/^(?:我想|我要|我)?(?:选择|选定|选)\s*(.+)$/u);
  const target=move?"Travel alone to a reachable destination":wait?"Wait for an explicitly stated duration":
    choice?"选择当前剧情行动":"";
  const answers=Object.fromEntries(Object.entries(questions).map(([name,q])=>{
    if(q.type==="boolean") return [name,{type:"boolean",probability:0}];
    if(q.type!=="choice") throw Error("unknown intent");
    const keys=Object.keys(q.criteria);
    const matches=keys.filter(k=>{
      if(name==="action") return /^a\d+$/.test(k)&&q.criteria[k]===target;
      if(!/^v\d+$/.test(k)) return false;
      const label=q.criteria[k];
      return move?label===move[1]:!!choice&&[choice[1],"选"+choice[1]].some(x=>label===x||label.endsWith(" · "+x));
    });
    const selected=matches.length===1?matches[0]:name==="action"?"unclear":"unknown";
    return [name,{type:"choice",choice:selected,confidence:1,probabilities:Object.fromEntries(keys.map(k=>[k,Number(k===selected)]))}];
  }));
  return {model:"offline-rules",answers};
}

export async function openSession(pack:Pack,preset:string,file:string|((pin:string)=>string)=":memory:",campaign?:Campaign){
  const trace=createTrace();
  const decision:Entry={module:{id:"wsp-session-dialogue",version:"1.0.0",inject:[CONTEXT_V1,...(campaign?[VECTOR_RECALL_V1]:[])],provides:[DECISION_V1],
    apply(ctx){
      const context=ctx.get(CONTEXT_V1) as ContextV1;
      const vectors=campaign?ctx.get(VECTOR_RECALL_V1) as VectorRecallV1:undefined;
      ctx.provide(DECISION_V1,{async decide(o,actions,signal){
        const start=performance.now();
        const build=()=>context.build(o,actions);
        const built=vectors?await vectors.withQuery(o.self.id,o.playerText,build,signal):build();
        const prompt=campaign?.embedding
          ?(await withKnowledgeAsync(pack,preset,o,built,{encoder:campaign.embedding,vectorBackend:campaign.vectorBackend,signal})).prompt
          :withKnowledge(pack,preset,o,built).prompt;
        const phone=actions.some(a=>a.id==="message.send.v1");
        const proactive=phone&&!actions.some(a=>a.id==="message.later.v1");
        const result={capability:phone?"message.send.v1":"dialogue.speak.v1",args:{text:phone?(proactive?"现在方便聊聊吗？":"收到消息了。"):"我听到了。"}};
        trace.observe({task:"character",mode:"offline",model:"offline-rules",providerId:"local",actor:o.self.id,
          system:"离线固定回复，未请求模型",input:prompt,output:JSON.stringify(result),ms:performance.now()-start});
        return result;
      }} satisfies DecisionV1);
    }},config:null};
  const typed:Entry={module:mockTypedDecision(request=>{
    const result=interpret(request);
    trace.observe({actor:"玩家",input:request.state,output:result,ms:0});
    return result;
  }),config:null};
  const providers=campaign?{generator:local("campaign-diary",DAILY_GENERATOR_V3,{fits:()=>true,async generate(b:EventDailyBrief){return diary(b,true);}}),
    reviewer:local("wsp-growth",COGNITION_REVIEW_V4,review),
    auditor:local("wsp-continuity",IDENTITY_AUDIT_V3,audit)}:memory;
  const base=runtimeProfile(pack,preset,decision,typed,providers,campaign);
  const selected=pack.presets.find(p=>p.id===preset)!;
  const mounted=mountCif(base,pack,selected);
  const profile=campaign?hybrid(mounted,campaign):mounted;
  const game=await openPlayerWorld(profile,typeof file==="string"?file:file(profile.id));
  const ids=selected.characters;
  const roster=pack.characters.filter(a=>ids.includes(a.id)).map(a=>a.name as string);
  function snapshot(actor?:string){
    const started=!!game.opening!.current();
    const base=inspectWorld(game.host,trace,roster,null,actor,!started);
    const story=game.host.service<UnifiedStoryV1>(UNIFIED_STORY_V1)!;
    const flags=game.host.service<StoryFlagsV1>(STORY_FLAGS_V1)!;
    const inbox=started?game.phone!.inbox():[];
    const {id,version}=pack.manifest[0];
    return {...base,wsp:{id,version,preset,threads:inbox.length,unread:inbox.reduce((n,c)=>n+c.unread,0),
      flags:pack.flags.map(f=>({id:f.id,value:flags.changes(f.id).at(-1)?.value??flags.definition(f.id)?.initial})),
      hooks:pack.hooks.filter(h=>selected.hooks.includes(h.id)).map(h=>{
        const state=story.status(h.id);
        return {id:h.id,phase:state.phase,result:state.outcome?.key};
      })}};
  }
  return {game,roster,snapshot,cif:cifSession(game,pack,selected)};
}
