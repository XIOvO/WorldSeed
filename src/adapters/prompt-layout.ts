import {AsyncLocalStorage} from "node:async_hooks";
import type {PiAttempt} from "../plugins/decision-pi/public.ts";

export type Message={role:"system"|"developer"|"user"|"assistant";content:string};
export type Directive={id:string;content:string;priority?:number;enabled?:boolean;role?:"system"|"developer";task?:string};
export type Layout={mode:"legacy"|"messages";instructions?:Directive[];mergeConsecutiveUsers?:boolean;historyLines?:number;wrapHistoryReply?:boolean;sendInstructions?:boolean};
export type Wire={messages?:readonly Message[];sent?:Message[]};
export const wireContext=new AsyncLocalStorage<Wire>();

function invalid():never{throw Error("prompt_layout_invalid");}
export function validateMessages(input:readonly Message[]){
  if(!Array.isArray(input)||!input.length||input.length>512) invalid();
  let length=0;
  return Object.freeze(input.map(m=>{
    if(!m||!["system","developer","user","assistant"].includes(m.role)||typeof m.content!=="string"||
      Object.keys(m).some(k=>k!=="role"&&k!=="content")||(length+=m.content.length)>180000) invalid();
    return Object.freeze({role:m.role,content:m.content});
  }));
}
export function parseLayout(value:unknown,tasks:readonly string[]):Layout{
  const l=value as Layout;
  if(!l||!["legacy","messages"].includes(l.mode)||Object.keys(l).some(k=>!["mode","instructions","mergeConsecutiveUsers","wrapHistoryReply","historyLines","sendInstructions"].includes(k))) invalid();
  if(l.mergeConsecutiveUsers!==undefined&&typeof l.mergeConsecutiveUsers!=="boolean") invalid();
  if(l.wrapHistoryReply!==undefined&&typeof l.wrapHistoryReply!=="boolean") invalid();
  if(l.sendInstructions!==undefined&&typeof l.sendInstructions!=="boolean") invalid();
  if(l.historyLines!==undefined&&(!Number.isInteger(l.historyLines)||l.historyLines<1||l.historyLines>128)) invalid();
  const ids=new Set<string>();
  if(l.instructions!==undefined&&(!Array.isArray(l.instructions)||l.instructions.length>64)) invalid();
  for(const d of l.instructions??[]){
    if(!d||Object.keys(d).some(k=>!["id","role","content","task","priority","enabled"].includes(k))||
      typeof d.id!=="string"||!d.id.trim()||ids.has(d.id)||typeof d.content!=="string"||!d.content.trim()||
      d.content.length>8000||d.role!==undefined&&!["system","developer"].includes(d.role)||
      d.priority!==undefined&&!Number.isSafeInteger(d.priority)||d.enabled!==undefined&&typeof d.enabled!=="boolean"||
      d.task!==undefined&&!tasks.includes(d.task)||/\{\{/.test(d.content.replace(/\{\{(char|task|location)\}\}/g,""))) invalid();
    ids.add(d.id);
  }
  return structuredClone(l);
}
export function compose(layout:Layout,task:string,request:PiAttempt){
  if(layout.mode==="legacy") return undefined;
  const turns=request.turns?.();
  const vars={char:request.actorId,task,location:turns?.location};
  const instructions=layout.sendInstructions===false?[]:(layout.instructions??[]).filter(d=>d.enabled!==false&&(!d.task||d.task===task))
    .sort((a,b)=>(b.priority??0)-(a.priority??0)).map(d=>({
      role:d.role??"system",content:d.content.replace(/\{\{(char|task|location)\}\}/g,(_,key:keyof typeof vars)=>vars[key]??invalid())
    }));
  // Keep the domain contract mandatory. Never interpolate player prose into instructions.
  const isHybrid=request.systemPrompt.includes("<reply>");
  const escapeXml=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
  let body:Message[]=(turns?.messages??[{role:"user" as const,content:request.prompt}]).map(m=>{
    if(layout.wrapHistoryReply&&isHybrid&&m.role==="assistant"&&!m.content.trim().startsWith("<reply>")){
      return {role:"assistant" as const,content:"<reply><dialogue>"+escapeXml(m.content)+"</dialogue></reply>"};
    }
    return m;
  });
  if(layout.mergeConsecutiveUsers){
    const merged:Message[]=[];
    for(const m of body){
      const prev=merged.at(-1);
      if(prev&&prev.role==="user"&&m.role==="user"){
        merged[merged.length-1]={role:"user",content:prev.content+"\n\n"+m.content};
      }else merged.push(m);
    }
    body=merged;
  }
  return validateMessages([...instructions,{role:"system",content:request.systemPrompt},...body]);
}
// Estimate text only. Provider totals and cache counts remain authoritative.
export function estimateText(content:string){
  let ascii=0,others=0;
  for(const c of content) if(c.codePointAt(0)!<128) ascii++;else others++;
  return Math.ceil(ascii/4)+others;
}

