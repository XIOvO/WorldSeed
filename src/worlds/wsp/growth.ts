import {object,type WorldProfile,type Json} from "../../sdk/index.ts";
import {EMBEDDING_V1,type EmbeddingV1} from "../../sdk/services/embedding.ts";
import type {EventCognitionReview,EventIdentityAuditor,EventReviewEvidence} from "../../sdk/services/event-consumers.ts";
import {withVectorRecall} from "../../adapters/vector-world.ts";
import {loadUSearch} from "../../adapters/usearch.ts";
import {pairs} from "./features.ts";
import {createRequire} from "node:module";
import type {openingDraft} from "../../adapters/opening-draft.ts";

export type Draft=Awaited<ReturnType<typeof openingDraft>>;
export type Campaign={draft:Draft;key:string;file:string;embedding?:EmbeddingV1;vectorBackend?:"exact"|"auto"|"usearch"};
const anchor="与玩家交流时保留自己的表达风格。";
const evolved=anchor+"经过多日当面交流、私信和共同活动，可以引用双方经历过的事。";
const groups=["conversation","message","choice"].map(id=>({id,description:id,capacity:65}));
export function enrich(actorId:string,seed?:Draft["relationships"][number]){
  const entries:Json[]=[
    {id:"player-social",version:1,kind:"social",targetId:"player",text:seed?.impression||"对玩家尚无明确印象。",sourceIds:["opening"]},
    {id:"player-belief",version:1,kind:"belief",text:"尚不确定玩家是否会持续参与活动。",sourceIds:["opening"]},
    {id:"player-style",version:1,kind:"identity",section:"expression",text:anchor,sourceIds:["opening"]},
    ...(seed?.shared?[{id:"prior-shared",version:1,kind:"belief",text:"共同经历："+seed.shared,sourceIds:["opening"]}]:[])
  ];
  const policies=["player-social","player-belief"].map(targetId=>({actorId,targetId,threshold:45,groups}));
  const identity={actorId,targetId:"player-style",groups,threshold:110,minGroups:3,minDays:3,minSpanDays:4,anchors:[anchor]};
  return {entries,policies,identity};
}
function channel(e:EventReviewEvidence){
  if(e.sourceType==="talk.spoke") return "conversation";
  if(e.sourceType==="phone.posted"&&object(e.payload).actor===null) return "message";
  if(e.sourceType==="wsp.chosen") return "choice";
  return "";
}
function impact(targetId:string,e:EventReviewEvidence){
  return {targetId,evidenceId:e.id,groupId:channel(e),direction:"oppose",diagnosticity:targetId==="player-style"?0.25:1,credibility:1,novelty:1,reason:"本人可见的互动已改变此前的不确定状态"};
}
export const review:EventCognitionReview={
  async assess(b){
    const byChannel=new Map(b.evidence.filter(e=>channel(e)&&(e.sourceType!=="talk.spoke"||object(e.payload).character===b.actorId)).map(e=>[channel(e),e]));
    const impacts=b.targets.flatMap(t=>{
      const e=t.id==="player-belief"?byChannel.get("choice"):byChannel.get("conversation")??byChannel.get("message");
      return t.version===1&&e?[impact(t.id,e)]:[];
    });
    const identityImpacts=b.identityTargets.some(t=>t.id==="player-style"&&t.version===1)?
      [...byChannel.values()].map(e=>impact("player-style",e)):[];
    return {l2:{impacts,knowledge:[]},identityImpacts};
  },
  async revise(rows){
    return rows.map(({target})=>({targetId:target.id,text:target.id==="player-social"?
      target.text+" 我和玩家已有直接交流。":"我见过玩家参与活动，但尚不确定以后是否会继续。"}));
  },
  async proposeIdentityBatch(rows){return rows.map(r=>({targetId:r.target.id,text:evolved}));}
};
export const audit:EventIdentityAuditor={
  async auditBatch(rows,proposals){
    const row=rows[0],p=proposals[0];
    if(rows.length!==1||proposals.length!==1||row.target.id!=="player-style"||row.target.text!==anchor||
      p.targetId!==row.target.id||p.text!==evolved||row.days<3||row.spanDays<4||row.groups<3||
      !groups.every(g=>row.evidence.some(e=>channel(e)===g.id))) throw Error("wsp_identity_audit_failed");
    return {items:[{...p,version:row.target.version}],necessity:true,evidence:true,continuity:true,minimality:true,
      reason:"仅调整共同经历的表达方式，保留原有人格与语气。"};
  }
};

// Character pairs are a reproducible local feature space, not a semantic embedding model.
const encoder:EmbeddingV1={
  space:{provider:"local",model:"char-pairs",revision:"1",dimensions:512},
  async embed(texts,signal){
    return texts.map(text=>{
      signal?.throwIfAborted();
      return pairs(text);
    });
  }
};
export function hybrid(profile:WorldProfile,c:Campaign){
  const base={...profile,id:"campaign-"+c.key};
  let graph=true;
  try{createRequire(import.meta.url).resolve("graphology");}catch{graph=false;}
  const activeEncoder=c.embedding??encoder;
  const pluginId=c.embedding?"wsp-campaign-embedding":"offline-pairs";
  return withVectorRecall(base,{file:c.file+".vectors.sqlite",saveId:c.key,branchId:"main",minCosine:0.22,
    backend:c.vectorBackend??(loadUSearch(false)?"usearch":"exact"),graph,allow:()=>true,
    embedding:{module:{id:pluginId,version:"1.0.0",inject:[],provides:[EMBEDDING_V1],
      apply(ctx){ctx.provide(EMBEDDING_V1,activeEncoder);}},config:null}});
}
