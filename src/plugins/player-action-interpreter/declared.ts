import {object,type Json,type PluginModule} from "../../sdk/index.ts";
import {TYPED_DECISION_V1,normalizeTypedRequest,validateTypedResult,type TypedDecisionV1,type DecisionQuestion} from "../../sdk/services/typed-decision.ts";
import {PLAYER_CAPABILITY_CATALOG_V1,PLAYER_ACTION_INTERPRETER_V2,capabilityServiceName,validateDescriptor,validateDeclaredAction,type PlayerCapabilityV1,type PlayerCapabilityCatalogV1,type PlayerActionInterpreterV2,type PlayerCapabilityDescriptor,type DeclaredInterpretation} from "../../sdk/services/player-capability.ts";
const clarify=(reason:string):DeclaredInterpretation=>({kind:"clarify",reason});

/** Explicit Cordis service bindings; no action vocabulary or hidden plugin loader. */
export function declaredActionInterpreter(serviceNames:readonly string[],route?:(fallback:TypedDecisionV1)=>TypedDecisionV1):PluginModule{
  const names=[...serviceNames];return {id:"player-action-interpreter",version:"2.0.0",inject:[TYPED_DECISION_V1,...names],provides:[PLAYER_CAPABILITY_CATALOG_V1,PLAYER_ACTION_INTERPRETER_V2],apply(ctx,config){
    if(!names.length||names.length>18||new Set(names).size!==names.length||names.some(n=>!capabilityServiceName(n))||JSON.stringify(object(config).services)!==JSON.stringify(names))throw Error("player_capability_config_invalid");
    const services=names.map(n=>ctx.get(n) as PlayerCapabilityV1),local=ctx.get(TYPED_DECISION_V1) as TypedDecisionV1,typed=route?.(local)??local;
    for(const s of services)if(!Array.isArray(s.namespaces)||s.namespaces.some(n=>typeof n!=="string"||! /^[a-z][a-z0-9-]*$/.test(n)||n==="clock")||new Set(s.namespaces).size!==s.namespaces.length||typeof s.describe!=="function"||typeof s.plan!=="function"||typeof s.validate!=="function")throw Error("player_capability_invalid");
    const shutdown=new AbortController();ctx.effect(()=>()=>shutdown.abort());
    const snapshot=()=>{const rows:{d:PlayerCapabilityDescriptor;s:PlayerCapabilityV1}[]=[];for(const s of services){const ds=s.describe();if(!Array.isArray(ds))throw Error("player_capability_invalid");for(const d of ds as readonly PlayerCapabilityDescriptor[]){validateDescriptor(d);if(d.fields.some(f=>f.kind==="literal")&&!s.parseLiteral)throw Error("player_capability_invalid");rows.push({d:structuredClone(d),s});}}if(rows.length>18||new Set(rows.map(x=>x.d.id)).size!==rows.length||rows.filter(r=>r.d.speechOnly).length>1)throw Error("player_capability_invalid");return rows;};
    snapshot();const catalog:PlayerCapabilityCatalogV1={list:()=>snapshot().map(x=>x.d),resolve:id=>snapshot().find(x=>x.d.id===id)?.s};ctx.provide(PLAYER_CAPABILITY_CATALOG_V1,catalog);
    const service:PlayerActionInterpreterV2={async interpret(input,signal){
      signal=AbortSignal.any([shutdown.signal,...(signal?[signal]:[])]);if(typeof input!=="string"||!input.trim()||input.length>4000)return clarify("invalid_input");if(signal.aborted)return {kind:"unavailable",reason:"cancelled"};
      try{const all=snapshot(),rows=all.filter(r=>!r.d.speechOnly),context=services.flatMap(s=>s.context?[s.context()]:[]),criteria={none:"No physical action (spoken dialogue, silence, inner thought, or non-verbal reaction)",unclear:"Ambiguous, unsupported or multiple physical actions",...Object.fromEntries(rows.map((r,i)=>[`a${i}`,r.d.description]))};
        const first=normalizeTypedRequest({state:{input,context},questions:{action:{type:"choice",instructions:"Select the one currently intended physical action. Hypothetical, past, negated, interrupted or cancelled actions do not count; pure silence, inner thought or non-verbal reaction is none. Unsupported/multiple physical actions are unclear.",criteria},speech:{type:"boolean",instructions:"Can the ENTIRE original text be taken verbatim as spoken dialogue? False for narration or mixed quoted speech. Never invent or extract words."},silence:{type:"boolean",instructions:"Is the player expressing silence, non-verbal posture/reaction, inner thought/monologue, or passively waiting for others to speak (with no spoken dialogue and no physical action)?"}}});
        const answer=validateTypedResult(first,await typed.evaluate(first,signal));if(signal?.aborted)return {kind:"unavailable",reason:"cancelled"};const a=answer.answers.action,w=answer.answers.speech,z=answer.answers.silence;
        if(a.type!=="choice"||w.type!=="boolean"||z.type!=="boolean")return clarify("uncertain_action");
        if((a.choice==="none"||a.choice==="unclear"||a.probabilities[a.choice]<.7)&&w.probability<=.3){
          if(z.probability>=.7)return clarify("silence_narration");
          if(a.choice==="none"||a.choice==="unclear"||a.probabilities[a.choice]<.7)return clarify("narration_review");
        }
        if(a.probabilities[a.choice]<.7||a.choice==="unclear"||(w.probability>.3&&w.probability<.7))return clarify("uncertain_action");
        if(a.choice==="none")return w.probability>=.7&&all.some(r=>r.d.speechOnly)?{kind:"dialogue",speech:input}:clarify(w.probability<=.3?"narration_review":"uncertain_dialogue");
        const row=rows[Number(a.choice.slice(1))];if(!row)return clarify("action_unavailable");const d=row.d,speech=w.probability>=.7?input:null;if(speech!==null&&d.speech==="forbid")return clarify("speech_not_supported");
        const args:Record<string,string>={},questions:Record<string,DecisionQuestion>={},choices=d.fields.filter(f=>f.kind==="choice");
        for(const f of d.fields)if(f.kind==="literal"){const value=row.s.parseLiteral!(d.id,f.name,input);if(value===undefined)return clarify("literal_required");args[f.name]=value;}
        choices.forEach((f,i)=>{if(f.kind!=="choice")return;questions[`p${i}`]={type:"choice",instructions:`${f.description}. Select unknown when missing, ambiguous or unavailable; never guess.`,criteria:{unknown:"Unknown or unavailable",...Object.fromEntries(f.options.map((o,j)=>[`v${j}`,o.label]))}};});
        if(choices.length){const req=normalizeTypedRequest({state:{input,action:d.description,context} as Json,questions}),resp=validateTypedResult(req,await typed.evaluate(req,signal));if(signal?.aborted)return {kind:"unavailable",reason:"cancelled"};for(const [i,f] of choices.entries()){if(f.kind!=="choice")continue;const v=resp.answers[`p${i}`];if(v.type!=="choice"||v.choice==="unknown"||v.probabilities[v.choice]<.7)return clarify("parameter_required");const option=f.options[Number(v.choice.slice(1))];if(!option)return clarify("parameter_required");args[f.name]=option.value;}}
        const action={id:d.id,args};if(!validateDeclaredAction(action,d)||!row.s.validate(structuredClone(action)))return clarify("action_invalid");return {kind:"candidate",action,speech};
      }catch{return {kind:"unavailable",reason:signal?.aborted?"cancelled":"decision_failed"};}
    }};ctx.provide(PLAYER_ACTION_INTERPRETER_V2,service);
  }};
}
