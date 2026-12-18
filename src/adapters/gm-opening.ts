import { object, type WorldProfile } from "../sdk/index.ts";
import type { ClockView } from "../sdk/services/world-clock.ts";
import type { ProfileInput, SchoolPerson, Start, Tie } from "./player-profile.ts";

export type OpeningRequest = Omit<ProfileInput,"start"> & {start?:string};
type Setting = {actor:string; id:string};
type Suggestion = {key:string; value:string; evidence:string};
type Choice = {id:string; label:string; when:Record<string,string>};
type Place = Start & { preferred:boolean };
export type OpeningBrief = {
  date:string; time:string; biography:string; starts:Place[];
  school:{grade?:string; class?:string; club?:string};
  ties:{id:Tie; label:string}[];
  settings:(Setting & {text:string})[];
  people:(SchoolPerson & {relation:Tie; fixed:boolean})[];
  questions:Choice[]; answers:Record<string,string>; schoolNames:string[];
};
export type OpeningDirector = (brief:OpeningBrief, signal:AbortSignal)=>Promise<unknown>;
export type OpeningGmOptions = {
  decide?:OpeningDirector;
  schoolNames?:string[];
  settings?:Setting[];
  // Ordered preferences supplied by this world. The world clock itself is read-only.
  preferences?:{start:string; from:string; until:string; requires?:Setting}[];
};

// Read only explicitly approved setting summaries in the already assembled opening snapshot.
// Never forward the full roster configuration, future events, editorial database or actor CIF.
export function gmContext(profile:WorldProfile, starts:Start[], options:OpeningGmOptions) {
  const source=profile.plugins.find(p=>p.module.id==="canon-context");
  const config=source && object(source.config);
  const rows=Array.isArray(config?.cast)?config.cast:config?[config]:[];
  const settings=(options.settings??[]).map(({actor,id})=>{
    const row=rows.find(raw=>object(raw).actor===actor);
    const facts=row && object(row).facts;
    const fact=Array.isArray(facts) && facts.find(raw=>object(raw).id===id);
    const text=fact && object(fact).text;
    if (typeof text!=="string" || !text.trim()) throw Error("gm_setting_missing");
    return {actor,id,text};
  });
  const preferences=structuredClone(options.preferences??[]);
  for(const {start,from,until,requires} of preferences) {
    if(!starts.some(s=>s.id===start) || from>=until ||
      ![from,until].every(t=>/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(t)) ||
      (requires && !settings.some(s=>s.actor===requires.actor && s.id===requires.id)))
      throw Error("gm_preference_invalid");
  }
  const places=structuredClone(starts);
  const schoolNames=structuredClone(options.schoolNames??[]);
  return ({date,time}:ClockView)=>{
    const match=preferences.find(p=>p.from<=time && time<p.until);
    return {date,time,settings,schoolNames,starts:places.map(s=>({...s,preferred:s.id===match?.start}))};
  };
}

const visible=(q:Choice, answers:Record<string,string>)=>
  Object.entries(q.when).every(([key,value])=>answers[key]===value);

// Local deterministic provider. Only a complete affirmative or negative clause counts.
export const offlineOpeningDirector:OpeningDirector=async(brief,signal)=>{
  signal.throwIfAborted();
  const clauses=brief.biography.split(/[，。；！？,;!?\r\n]+/u).map(s=>s.trim()).filter(Boolean);
  const suggestions:Suggestion[]=[];
  const answers={...brief.answers};
  for(const person of brief.people) {
    if(person.fixed || person.relation!=="unknown") continue;
    const names=[person.label,...person.aliases];
    const known=clauses.find(s=>names.some(n=>s===n+"也认识我" || s===n+"以前就认识我"));
    const unknown=clauses.find(s=>names.some(n=>s===n+"从未见过我" || s===n+"不认识我"));
    if(known && unknown) throw Error("gm_conflict:"+person.key);
    if(known || unknown) suggestions.push({key:person.key,value:known?"old-friend":"stranger",evidence:known??unknown!});
  }
  for(const q of brief.questions) {
    if(!visible(q,answers) || Object.hasOwn(answers,q.id)) continue;
    const subject=brief.people.find(p=>q.when[p.key]==="childhood");
    const names=subject?[subject.label,...subject.aliases]:[];
    const yes:string[]=[],no:string[]=[];
    if(q.id==="transfer") {
      for(const school of ["本校","这所学校",...brief.schoolNames]) {
        yes.push("我即将转入"+school,"我已确定转入"+school,"我将转入"+school);
        no.push("我不打算转入"+school,"我不会转入"+school);
      }
    }
    for(const name of names) {
      if(q.id==="visits") {
        yes.push("我家和"+name+"家以前有往来","我家和"+name+"家是世交");
        no.push("我家和"+name+"家没有往来");
      } else if(q.id==="visits-known") {
        yes.push(name+"知道两家以前有往来");
        no.push(name+"不知道两家以前有往来");
      } else if(q.id==="notice") {
        yes.push(name+"已经知道我要转学",name+"提前知道我要转学");
        no.push(name+"还不知道我要转学",name+"不知道我要转学");
      }
    }
    const positive=clauses.find(s=>yes.includes(s)), negative=clauses.find(s=>no.includes(s));
    if(positive && negative) throw Error("gm_conflict:"+q.id);
    if(positive || negative) {
      const value=positive?"yes":"no";
      answers[q.id]=value;
      suggestions.push({key:q.id,value,evidence:positive??negative!});
    }
  }
  const start=brief.starts.find(s=>s.preferred)??brief.starts[0];
  return {start:start.id,suggestions};
};

function invalid():never {throw Error("gm_proposal_invalid");}
function record(value:unknown,keys:string[]) {
  if(!value || typeof value!=="object" || Array.isArray(value) ||
    Object.keys(value).length!==keys.length || !keys.every(k=>Object.hasOwn(value,k))) return invalid();
  return value as Record<string,unknown>;
}

// An external provider can nominate an option, never a grant, arbitrary actor text or a write.
export async function proposeOpening(brief:OpeningBrief,request:OpeningRequest,
  decide:OpeningDirector,signal:AbortSignal) {
  signal.throwIfAborted();
  // Cancellation also frees the caller when a provider ignores its signal.
  let onAbort!:()=>void;
  const stopped=new Promise<never>((_,reject)=>{
    onAbort=()=>reject(signal.reason);
    signal.addEventListener("abort",onAbort,{once:true});
  });
  let raw:unknown;
  try {raw=await Promise.race([decide(structuredClone(brief),signal),stopped]);}
  finally {signal.removeEventListener("abort",onAbort);}
  signal.throwIfAborted();
  const {start,suggestions}=record(raw,["start","suggestions"]);
  if(typeof start!=="string" || !brief.starts.some(s=>s.id===start) ||
     !Array.isArray(suggestions) || suggestions.length>brief.people.length+brief.questions.length) return invalid();
  const draft:ProfileInput={...request,start:request.start??start};
  const changes:Suggestion[]=[];
  const seen=new Set<string>();
  for(const suggestion of suggestions) {
    const {key,value,evidence}=record(suggestion,["key","value","evidence"]);
    if(typeof key!=="string" || typeof value!=="string" || typeof evidence!=="string" ||
      !evidence.trim() || evidence.length>240 || !brief.biography.includes(evidence) || seen.has(key)) return invalid();
    seen.add(key);
    const person=brief.people.find(p=>p.key===key);
    if(person) {
      if(person.fixed || person.relation!=="unknown" || !brief.ties.some(t=>t.id===value)) return invalid();
      (draft.decisions??={})[key]={relation:value as Tie};
    } else {
      if(!brief.questions.some(q=>q.id===key) || Object.hasOwn(brief.answers,key) ||
        (value!=="yes" && value!=="no")) return invalid();
      (draft.followUps??={})[key]=value;
    }
    changes.push({key,value,evidence});
  }
  return {draft,changes,
    origin:request.start!==undefined?"player":brief.starts.find(s=>s.id===start)!.preferred?"preference":"gm"};
}
