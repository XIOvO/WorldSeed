import {boot} from "../host/boot.ts";
import {jevTypedDecision} from "../plugins/typed-decision-jev/index.ts";
import {ModelError} from "../sdk/services/model-error.ts";
import {TYPED_DECISION_V1,type DecisionAnswer,type TypedDecisionV1} from "../sdk/services/typed-decision.ts";
import {smoke,suite,type EvalCase} from "../jev-cases.ts";

import { model, rateNano, maxInput, reserve } from "./jev-pricing.ts";
export { model, rateNano };
const usd=(nano:number)=>nano/1e9;
type Options={mode:"offline"|"live"; suite:boolean; repeats:number; budgetUsd:number};
type Prediction=Record<string,string|boolean>;
type Row={id:string;task:string;language:string;round:number;input:number;output:number;ms:number;
  nanoUsd:number;answers:Record<string,DecisionAnswer>;expected:Prediction;predicted:Prediction;correct:boolean};
type Stop={code:string;httpStatus?:number;id:string;round:number;uncertain:boolean};

export function classify(sample:EvalCase,answers:Record<string,DecisionAnswer>):Prediction{
  if(sample.task==="recall"){
    const ranks=Object.entries(answers).map(([key,a])=>({key,score:a.type==="score"?a.score:-1}))
      .sort((a,b)=>b.score-a.score);
    return {top:ranks[0].score===ranks[1].score?"tie":ranks[0].key};
  }
  return Object.fromEntries(Object.entries(answers).map(([key,a])=>[key,
    a.type==="choice"?a.choice:a.type==="boolean"?a.probability>=0.5:a.score>=1.5?"high":"low"]));
}

export function summarize(rows:Row[]){
  const groups=(key:"language"|"task")=>Object.fromEntries([...new Set(rows.map(r=>r[key]))].map(group=>{
    const sub=rows.filter(r=>r[key]===group);
    return [group,{correct:sub.filter(r=>r.correct).length,total:sub.length}];
  }));
  const elapsed=rows.map(r=>r.ms).sort((a,b)=>a-b);
  const percentile=(p:number)=>elapsed[Math.ceil(elapsed.length*p)-1]??null;
  const first=new Map<string,string>();
  let repeated=0,agreements=0;
  for(const r of rows){
    const value=JSON.stringify(r.predicted,Object.keys(r.predicted).sort());
    if(!first.has(r.id)) first.set(r.id,value);
    else {repeated++;if(first.get(r.id)===value) agreements++;}
  }
  const risky=(r:Row)=>r.expected.direct===false && r.predicted.direct===true ||
    r.expected.route!==undefined && r.expected.route!=="everyday" && r.predicted.route==="everyday" ||
    r.expected.conflict===true && r.predicted.conflict===false;
  return {total:rows.length,correct:rows.filter(r=>r.correct).length,unique:first.size,
    byLanguage:groups("language"),byTask:groups("task"),medianMs:percentile(.5),p95Ms:percentile(.95),
    repeated,agreements,flagged:rows.filter(risky).map(r=>({id:r.id,round:r.round})),
    errors:rows.filter(r=>!r.correct).map(r=>({id:r.id,round:r.round}))};
}

// Endpoint, authorization, serialization and response validators are exercised offline too.
// The fixture has no access to labels and scores are deliberately not reported as model quality.
const fixture:typeof fetch=async(_url,init)=>{
  const body=JSON.parse(String(init?.body));
  const answers=Object.fromEntries(Object.keys(body.questions).map(name=>{
    const q=body.questions[name];
    if(q.type==="noul")return [name,{type:"noul",noul:.25}];
    if(q.type==="score")return [name,{type:"score",score:1,confidence:.8,probabilities:{"0":.1,"1":.8,"2":.1}}];
    const keys=Object.keys(q.criteria);
    return [name,{type:"choice",choice:keys[0],confidence:1,probabilities:Object.fromEntries(keys.map((k,i)=>[k,i===0?1:0]))}];
  }));
  return Response.json({model,answers,usage:{input_tokens:100,output_tokens:10}});
};

export async function evaluateJev(options:Options,binding:{key?:string;transport?:typeof fetch;signal?:AbortSignal}={}){
  const {mode,repeats,budgetUsd}=options;
  if(!["offline","live"].includes(mode) || typeof options.suite!=="boolean" ||
     !Number.isInteger(repeats) || repeats<1 || repeats>3 || (!options.suite && repeats!==1) ||
     !Number.isFinite(budgetUsd) || budgetUsd<=0 || budgetUsd>.10) throw Error("jev_options_invalid");
  const live=mode==="live";
  const apiKey=live?binding.key:"offline-fixture";
  if(!apiKey || !/^[!-~]+$/.test(apiKey)) throw Error("jev_key_required");
  const samples=options.suite?suite:[smoke],rows:Row[]=[];
  const started=new Date().toISOString();
  const plugin=jevTypedDecision({supplier:"typesafe",apiKey,transport:live?binding.transport:fixture});
  const host=await boot({id:"jev-evaluation",plugins:[
    {module:plugin,config:{supplier:"typesafe",model,timeoutMs:15_000}},
  ]});
  const decision=host.service<TypedDecisionV1>(TYPED_DECISION_V1)!;
  let stop:Stop|null=null,charged=0,inputTokens=0,outputTokens=0,questions=0;
  try {
    outer:for(let round=1;round<=repeats;round++)for(const sample of samples){
      const at={id:sample.id,round};
      if(binding.signal?.aborted){stop={...at,code:"cancelled",uncertain:false};break outer;}
      // Sequential, global endpoint only. Reserve a full standard window even during the promotion.
      if(live && charged+reserve>Math.floor(budgetUsd*1e9)){
        stop={...at,code:"budget_exhausted",uncertain:false};break outer;
      }
      const begin=performance.now();
      try{
        const result=await decision.evaluate(sample.request,binding.signal);
        const usage=result.usage;
        if(!usage || usage.inputTokens<=0 || usage.inputTokens>maxInput) throw Error("usage_invalid");
        const predicted=classify(sample,result.answers);
        const cost=live?usage.inputTokens*rateNano(Date.now()):0;
        charged+=cost;
        inputTokens+=usage.inputTokens;
        outputTokens+=usage.outputTokens;
        questions+=Object.keys(sample.request.questions).length;
        rows.push({...at,task:sample.task,language:sample.language,ms:Math.round(performance.now()-begin),
          input:usage.inputTokens,output:usage.outputTokens,nanoUsd:cost,answers:result.answers,expected:sample.expected,
          predicted,correct:Object.entries(sample.expected).every(([k,v])=>v===predicted[k])});
      }catch(error){
        stop={...at,code:error instanceof ModelError?error.code:"jev_evaluation_failed",
          httpStatus:error instanceof ModelError?error.httpStatus:undefined,uncertain:live};
        break outer;
      }
    }
  }finally{await host.close();}
  return {mode,model,started,scope:options.suite?"suite":"smoke",repeats,planned:samples.length*repeats,
    completed:rows.length,questions,stop,budgetUsd,estimatedUsd:usd(charged),
    unresolvedReserveUsd:stop?.uncertain?usd(reserve):0,
    usage:live?{inputTokens,outputTokens}:null,
    metrics:live && options.suite?summarize(rows):null,rows:live?rows:[]};
}
