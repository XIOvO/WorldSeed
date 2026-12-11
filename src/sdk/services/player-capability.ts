import type {Json} from "../index.ts";
import type {GroupStep} from "./atomic-group.ts";
import type {ActivityStart} from "./activity-clock.ts";

export const PLAYER_CAPABILITY_CATALOG_V1="world.player-capability-catalog.v1";
export const PLAYER_ACTION_INTERPRETER_V2="world.player-action-interpreter.v2";
export type ActionParameter={name:string;description:string;kind:"choice";options:readonly {value:string;label:string}[]}|{name:string;description:string;kind:"literal";maxLength:number};
export interface PlayerCapabilityDescriptor {id:string;description:string;fields:readonly ActionParameter[];speech:"separate"|"handled"|"forbid";speechOnly?:boolean;}
export interface DeclaredPlayerAction {id:string;args:Record<string,string>;}
export interface CapabilityInput {action:DeclaredPlayerAction;input:string;speech:string|null;recipients:readonly string[];requestId:string;}
export interface ActionPlanStep {step:GroupStep;candidate:Json;}
/** Only proposals; domain owners and Kernel still validate and commit. */
export interface PlayerActionPlan {before:readonly ActionPlanStep[];after:readonly ActionPlanStep[];seconds:number;minimumSeconds:number;start:ActivityStart|null;maxConcurrentSeconds?:number;result?:Json;}
export interface PlayerCapabilityV1 {
  readonly namespaces:readonly string[];
  describe():readonly PlayerCapabilityDescriptor[];
  /** Bounded player-visible context only, never private role profiles or internal commands. */
  context?():Json;
  parseLiteral?(actionId:string,field:string,input:string):string|undefined;
  validate(action:Readonly<DeclaredPlayerAction>):boolean;
  /** Actors whose cognition this action needs before planning. */
  participants?(input: Readonly<CapabilityInput>): readonly string[];
  plan(input:Readonly<CapabilityInput>,signal?:AbortSignal):Promise<PlayerActionPlan>|PlayerActionPlan;
}
export interface PlayerCapabilityCatalogV1 {list():readonly PlayerCapabilityDescriptor[];resolve(id:string):PlayerCapabilityV1|undefined;}
export type DeclaredInterpretation={kind:"candidate";action:DeclaredPlayerAction;speech:string|null}|{kind:"dialogue";speech:string}|{kind:"clarify"|"unavailable";reason:string};
export interface PlayerActionInterpreterV2 {interpret(input:string,signal?:AbortSignal):Promise<DeclaredInterpretation>;}
const idPattern=/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
const fieldPattern=/^[a-z][a-z0-9-]{0,31}$/;
export const capabilityServiceName=(v:unknown):v is string=>typeof v==="string"&&/^world\.player-capability\.[a-z0-9-]+\.v1$/.test(v);
const text=(v:unknown,n:number):v is string=>typeof v==="string"&&!!v.trim()&&v.length<=n;
export function validateDescriptor(d:PlayerCapabilityDescriptor):void{
  if(!d||!idPattern.test(d.id)||!text(d.description,90)||!["separate","handled","forbid"].includes(d.speech)||!Array.isArray(d.fields)||d.fields.length>6||new Set(d.fields.map(f=>f.name)).size!==d.fields.length||(d.speechOnly!==undefined&&typeof d.speechOnly!=="boolean")||(d.speechOnly&&(d.fields.length!==0||d.speech!=="handled")))throw Error("player_capability_invalid");
  for(const f of d.fields as readonly ActionParameter[]){if(!fieldPattern.test(f.name)||!text(f.description,300))throw Error("player_capability_invalid");if(f.kind==="choice"){if(!Array.isArray(f.options)||!f.options.length||f.options.length>18||new Set(f.options.map((o:{value:string;label:string})=>o.value)).size!==f.options.length||f.options.some((o:{value:string;label:string})=>!text(o.value,160)||!text(o.label,90)))throw Error("player_capability_invalid");}else if(f.kind!=="literal"||!Number.isSafeInteger(f.maxLength)||f.maxLength<1||f.maxLength>4000)throw Error("player_capability_invalid");}
}
export function validateDeclaredAction(action:DeclaredPlayerAction,d:PlayerCapabilityDescriptor):boolean{
  return !!action&&action.id===d.id&&!!action.args&&typeof action.args==="object"&&!Array.isArray(action.args)&&Object.keys(action.args).length===d.fields.length&&d.fields.every(f=>Object.hasOwn(action.args,f.name)&&(f.kind==="choice"?f.options.some(o=>o.value===action.args[f.name]):text(action.args[f.name],f.maxLength)));
}
