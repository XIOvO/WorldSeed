import type { PluginModule } from "../../sdk/index.ts";
import { PLAYER_ACTION_INTERPRETER_V1, type PlayerActionContext, type PlayerActionInterpreterV1, type PlayerInterpretation } from "../../sdk/services/player-action.ts";
import { TYPED_DECISION_V1, normalizeTypedRequest, validateTypedResult, type TypedDecisionV1 } from "../../sdk/services/typed-decision.ts";

const clarify = (reason:string):PlayerInterpretation => ({kind:"clarify",reason});
const validText = (v:unknown,max:number):v is string=>typeof v==="string"&&!!v.trim()&&v.length<=max;
function waitSeconds(text:string):number|undefined {
  // Only explicit positive Arabic-digit durations; no extrapolation from model output.
  const hits=[...text.normalize("NFKC").matchAll(/(?<![\d.\-−])([1-9]\d{0,4})\s*(小时|小時|時間|分钟|分鐘|分間|分|秒钟|秒鐘|秒|hours?|minutes?|seconds?|min|sec)(?![A-Za-z\d])/gi)];
  if(hits.length!==1)return undefined;
  const unit=hits[0][2].toLowerCase(); const factor=["小时","小時","時間","hour","hours"].includes(unit)?3600:["分钟","分鐘","分間","分","minute","minutes","min"].includes(unit)?60:1;
  const n=Number(hits[0][1])*factor; return n>0&&n<=86400?n:undefined;
}
export const playerActionInterpreter:PluginModule={id:"player-action-interpreter",version:"1.0.0",inject:[TYPED_DECISION_V1],provides:[PLAYER_ACTION_INTERPRETER_V1],apply(ctx,config){
  if(config!==null)throw Error("player_interpreter_config_invalid");
  const provider=ctx.get(TYPED_DECISION_V1) as TypedDecisionV1;
  const shutdown=new AbortController();ctx.effect(()=>()=>shutdown.abort());
  const service:PlayerActionInterpreterV1={async interpret(text,context,signal){
    if(shutdown.signal.aborted||signal?.aborted)return {kind:"unavailable",reason:"cancelled"};
    if(!validText(text,4000)||!validText(context.location,160)||!Array.isArray(context.exits)||!Array.isArray(context.visibleCharacters)||!Array.isArray(context.recentDialogue)||context.exits.length>18||context.visibleCharacters.length>18||context.recentDialogue.length>4||[...context.exits,...context.visibleCharacters].some(x=>!validText(x,160))||context.recentDialogue.some(x=>!validText(x.character,160)||!validText(x.player,4000)||!validText(x.reply,2000)))return clarify("context_or_input_out_of_bounds");
    const exits=[...new Set(context.exits)], actors=[...new Set(context.visibleCharacters)];
    const destinations={none:"No movement destination",unknown:"Missing, ambiguous or unavailable destination",...Object.fromEntries(exits.map((v,i)=>[`d${i}`,v]))};
    const companions={none:"No companion requested",unknown:"Missing, ambiguous, multiple or unavailable companion",...Object.fromEntries(actors.map((v,i)=>[`c${i}`,v]))};
    const combined=AbortSignal.any([shutdown.signal,...(signal?[signal]:[])]);
    try{
    const request=normalizeTypedRequest({state:{input:text,location:context.location,exits,visibleCharacters:actors,recentDialogue:context.recentDialogue},questions:{
      action:{type:"choice",instructions:"Which single action does the player presently intend? Mentions, past actions, hypothetical questions, negation and cancellation are not current actions. A farewell plus one action counts as that action. For multiple distinct physical actions or uncertainty select unclear.",criteria:{none:"No physical action",move:"Player wants to travel alone",invite:"Player invites a specific companion to travel together",wait:"Player wants to wait here",unclear:"Unclear, unsupported or multiple physical actions"}},
      applies:{type:"boolean",instructions:"Does the input clearly express a present, single, supported physical action (move, invitation or wait)? A question, hypothetical, cancellation or mere mention is false."},
      speech:{type:"boolean",instructions:"Can the ENTIRE original input be taken verbatim as spoken dialogue to characters? False for narration, mixed narration with quoted speech, or unclear mode. Do not extract or paraphrase."},
      destination:{type:"choice",instructions:"For movement or invitation, which reachable destination does the player intend? Use unknown for ambiguous or unavailable target; use none if no movement is intended.",criteria:destinations},
      companion:{type:"choice",instructions:"For an invitation, select the single explicitly intended visible companion (context may identify them). Unknown if ambiguous, multiple or unavailable. None if no companion is invited.",criteria:companions},
    }});
      const result=validateTypedResult(request,await provider.evaluate(request,combined));
      if(combined.aborted)return {kind:"unavailable",reason:"cancelled"};
      const a=result.answers.action,g=result.answers.applies,s=result.answers.speech,d=result.answers.destination,c=result.answers.companion;
      if(a.type!=="choice"||g.type!=="boolean"||s.type!=="boolean"||d.type!=="choice"||c.type!=="choice")return clarify("invalid_answer");
      // Initial conservative routing cutoffs only; not a calibrated accuracy guarantee.
      if(a.probabilities[a.choice]<.7||a.choice==="unclear")return clarify("uncertain_action");
      if(a.choice==="none")return g.probability<=.3&&s.probability>=.7?{kind:"dialogue",speech:text}:clarify("uncertain_dialogue");
      if(g.probability<.7|| (s.probability>.3&&s.probability<.7))return clarify("uncertain_action_or_speech");
      const speech=s.probability>=.7?text:null;
      if(a.choice==="wait") {const seconds=waitSeconds(text);return seconds===undefined?clarify("explicit_duration_required"):d.choice!=="none"||c.choice!=="none"?clarify("conflicting_wait_parameters"):{kind:"candidate",action:{kind:"wait",seconds},speech};}
      if(!/^d\d+$/.test(d.choice)||d.probabilities[d.choice]<.7)return clarify("destination_required");
      const target=exits[Number(d.choice.slice(1))];if(!target)return clarify("destination_required");
      if(a.choice==="move")return c.choice==="none"&&c.probabilities.none>=.7?{kind:"candidate",action:{kind:"move",destination:target},speech}:clarify("companion_uncertain");
      if(a.choice==="invite"&&/^c\d+$/.test(c.choice)&&c.probabilities[c.choice]>=.7){const companion=actors[Number(c.choice.slice(1))];if(companion)return {kind:"candidate",action:{kind:"invite",destination:target,companion},speech};}
      return clarify("companion_required");
    }catch{return {kind:"unavailable",reason:combined.aborted?"cancelled":"decision_failed"};}
  }};
  ctx.provide(PLAYER_ACTION_INTERPRETER_V1,service);
}};
