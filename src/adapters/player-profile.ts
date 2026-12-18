import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Json } from "../sdk/index.ts";
import { OPENING_GRANTS_V1 } from "../sdk/services/character-activation.ts";
import { OPENING_V1, type OpeningAnswers } from "../sdk/services/opening.ts";
import { reviewProfile } from "../plugins/opening/index.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../sdk/services/world-clock.ts";
import { gmContext, offlineOpeningDirector, proposeOpening, type OpeningGmOptions, type OpeningRequest } from "./gm-opening.ts";
import { openPlayerWorld } from "./player-world.ts";

export type SchoolPerson = { actor: string; key: string; label: string; aliases: string[] };
export type Start = { id:string; label:string; location:string };
export const ties = [
  {id:"unknown",label:"未设定",fact:null,known:false},
  {id:"stranger",label:"此前不认识",fact:"開始時点ではプレイヤーと面識がなかった。",known:false},
  {id:"nearby",label:"住在附近，是否认识未定",fact:null,known:false},
  {id:"nearby-stranger",label:"住在附近但不认识",fact:"開始時点ではプレイヤーと面識がなかった。",known:false},
  {id:"neighbor",label:"相识的邻居",fact:"開始時点でプレイヤーとは近所の顔見知りだった。",known:true},
  {id:"old-friend",label:"旧识",fact:"開始前からプレイヤーと面識があった。",known:true},
  {id:"childhood",label:"从小相识",fact:"プレイヤーとは子どもの頃からの知り合いだった。",known:true},
  {id:"relative",label:"亲戚",fact:"開始時点でプレイヤーとは親戚だった。",known:true},
  {id:"aunt",label:"玩家母亲的妹妹",fact:"私はプレイヤーの母の妹にあたる。",known:true},
] as const;
export type Tie = typeof ties[number]["id"];
export const personalFields = {
  name:"姓名", age:"年龄", gender:"性别", appearance:"外貌", grade:"年级", class:"班级",
  club:"社团", home:"住所", family:"家庭背景", biography:"身世原文",
} as const;
export type Personal = Partial<Record<keyof typeof personalFields,string>> & { name:string };
export type ProfileInput = {
  personal: Personal; start:string;
  followUps?: Record<string,"yes"|"no">;
  decisions?:Record<string,{relation:Tie; shared?:string; contact?:"in-touch"|"lost-touch"}>;
};
type Hint = { key:string; relation:Tie; evidence:string };

// Deliberately narrow, whole-clause matches. Never send an excerpt to an actor.
function match(clause:string, name:string): Tie | undefined {
  for (const prefix of ["我和","我与","我跟","和","与","跟"]) {
    const subject=prefix+name;
    if (!clause.startsWith(subject)) continue;
    const rest=clause.slice(subject.length);
    if (["从小认识","从小就认识","是青梅竹马","从小一起长大"].includes(rest)) return "childhood";
    if (["不认识","互不认识","从未见过"].includes(rest)) return "stranger";
    if (rest==="是邻居") return "nearby";
    if (rest==="是邻居但不认识") return "nearby-stranger";
    if (["是邻居而且认识","是相识的邻居"].includes(rest)) return "neighbor";
    if (rest==="是亲戚") return "relative";
    if (rest==="是旧识") return "old-friend";
  }
  if (["是我母亲的妹妹","是我妈妈的妹妹","则是我母亲的妹妹","是我的小姨"].some(s=>clause===name+s)) return "aunt";
  if (clause===name+"是我的亲戚") return "relative";
  if (clause==="我不认识"+name) return "stranger";
  if (/^(我)?(搬家后)?(恰好|刚好)?住在/u.test(clause) &&
      clause.replace(/^(我)?(搬家后)?(恰好|刚好)?住在/u,"")===name+"家附近") return "nearby";
}

export type SchoolLinks = { childhood:string; sister:string };
type Question = {id:string; label:string; when:OpeningAnswers; grant?:{actor:string; fact:string}};

function linkedQuestions(roster:SchoolPerson[], links?:SchoolLinks) {
  if (!links) return {questions:[] as Question[]};
  const friend=roster.find(p=>p.key===links.childhood);
  const sister=roster.find(p=>p.key===links.sister);
  if (!friend || !sister || friend===sister) throw Error("profile_link_invalid");
  const when={ [friend.key]:"childhood" };
  const questions:Question[]=[
    {id:"transfer",label:"开局时是否已确定即将转入本校？",when:{}},
    {id:"visits",label:"你家与"+friend.label+"家过去是否有往来？",when},
    {id:"visits-known",label:friend.label+"是否知道两家曾经有往来？",when:{...when,visits:"yes"},
      grant:{actor:friend.actor,fact:"以前、私の家族とプレイヤーの家族には付き合いがあった。"}},
    {id:"notice",label:friend.label+"是否提前知道你即将转入本校？",when:{...when,transfer:"yes"},
      grant:{actor:friend.actor,fact:"開始前にプレイヤーがこの学校に転入する予定だと知っていた。"}},
  ];
  return {questions,friend,sister};
}

export function schoolProfile(people: SchoolPerson[], starts: Start[], links?:SchoolLinks) {
  const roster=structuredClone(people);
  starts=structuredClone(starts);
  const {questions,friend,sister}=linkedQuestions(roster,links);
  const aliases = new Map<string,string>();
  for (const person of roster) {
    for (const name of [person.label,...person.aliases]) {
      const label=name.trim().normalize("NFKC");
      if (!label || (aliases.has(label) && aliases.get(label)!==person.key)) throw Error("profile_alias_ambiguous");
      aliases.set(label,person.key);
    }
  }
  const fields:Json[] = Object.entries(personalFields).map(([id,label])=>({
    id,label,kind:"text",maxLength:id==="biography"?4000:id==="name"?24:120,
    optional:id!=="name",private:id!=="name",
  }));
  fields.push({id:"start",label:"开局地点",kind:"choice",options:starts.map(({id,label})=>({id,label}))});
  const relationships=roster.map(({actor,key,label})=>{
    const history="shared-"+key, contact="contact-"+key;
    fields.push({id:contact,label:"开局时联络情况",kind:"text",maxLength:40,optional:true,sharedWith:actor});
    fields.push({id:history,label:"共同经历",kind:"text",maxLength:160,optional:true,sharedWith:actor});
    return {actor,id:key,label:"与"+label+"的关系",options:ties.map(({id,label,fact,known})=>
      ({id,label,fact,fields:known?["name",history,contact]:[]}))};
  });
  const config:Json = {title:"创建玩家档案",playerProfile:true,fields,relationships,...(questions.length?{questions}:{}),
    actors:roster.map(p=>p.actor),starts:starts.map(({id,location})=>({when:{start:id},location,grants:[]}))};

  function suggest(biography:string) {
    const hints:Hint[]=[], unassigned:string[]=[];
    const events:{kind:string; evidence:string; when?:string; possibleActor?:string}[]=[];
    let subject:string|undefined;
    for (const part of biography.split(/([，。；、！？,;!?\n\r]+)/u)) {
      const evidence=part.trim();
      if (/[。；！？;!?\n\r]/u.test(part)) subject=undefined;
      if (!evidence || /^[，。；、！？,;!?]+$/u.test(evidence)) continue;
      const clause=evidence.normalize("NFKC").replace(/\s+/gu,"");
      const hits:Hint[]=[];
      for (const [alias,key] of aliases) {
        const relation=match(clause,alias);
        if (relation) hits.push({key,relation,evidence});
      }
      if (hits.length===1) {
        hints.push(hits[0]);
        subject=hits[0].key;
        continue;
      }
      // These are review hints, not dated world events. Do not infer a reunion or loss of contact.
      const when=clause.match(/小学毕业后|初中毕业后|高中[一二三]年级|[一二三四五六七八九十0-9]+年前/u)?.[0];
      if (when && /分别$|分开$/u.test(clause)) {
        events.push({kind:"分别",when,evidence,possibleActor:subject});
      } else if (when && /回到|搬回|返回/u.test(clause)) {
        events.push({kind:"迁返",when,evidence});
      } else unassigned.push(evidence);
      subject=undefined;
    }
    return {hints,events,unassigned};
  }

  function prepare(input:ProfileInput) {
    const {personal,start,decisions={}}=input;
    if (Object.keys(personal).some(key=>!Object.hasOwn(personalFields,key)) ||
        Object.keys(decisions).some(key=>!roster.some(p=>p.key===key))) throw Error("profile_field_unknown");
    if (personal.age!==undefined && !/^[1-9]\d{0,2}$/.test(personal.age)) throw Error("profile_age_invalid");
    if (personal.biography!==undefined && (typeof personal.biography!=="string" || personal.biography.length>4000))
      throw Error("opening_answers_invalid");
    const info=suggest(personal.biography??"");
    const answers:OpeningAnswers={...personal,start};
    const selections=roster.map(({key,label,actor})=>{
      const evidence=info.hints.filter(h=>h.key===key);
      const values=new Set(evidence.map(h=>h.relation));
      const decision=decisions[key];
      if (Object.hasOwn(decisions,key) && (!decision || !Object.hasOwn(decision,"relation") ||
          Object.keys(decision).some(k=>!["relation","shared","contact"].includes(k)))) throw Error("profile_decision_invalid");
      if (!decision && values.size>1) throw Error("profile_conflict:"+key);
      const relation=decision?.relation??evidence[0]?.relation??"unknown";
      const option=ties.find(t=>t.id===relation);
      if (!option) throw Error("profile_relation_invalid");
      answers[key]=relation;
      if (decision?.shared!==undefined) answers["shared-"+key]=decision.shared;
      if (decision?.contact!==undefined) {
        if (!["in-touch","lost-touch"].includes(decision.contact)) throw Error("profile_contact_invalid");
        answers["contact-"+key]=decision.contact==="in-touch"?"連絡を取り合っていた":"連絡が途絶えていた";
      }
      return {key,actor,label,relation,description:option.label,evidence,manual:!!decision};
    });
    const followUps=input.followUps??{};
    // Validate submitted keys through the opening form too, including hidden children.
    for(const [id,value] of Object.entries(followUps)) {
      if (!questions.some(q=>q.id===id) || (value!=="yes" && value!=="no")) throw Error("profile_question_invalid");
      answers[id]=value;
    }
    const prompts=questions.filter(q=>Object.entries(q.when).every(([k,v])=>answers[k]===v))
      .map(q=>({id:q.id,label:q.label,answer:followUps[q.id],recipient:q.grant?.actor}));
    // The sister uses the existing per-person choice. Never create a second conflicting tie.
    const related=friend && sister && answers[friend.key]==="childhood" ? {
      key:sister.key,label:friend.label+"的姐姐（"+sister.label+"）在开局前认识你吗？",
      selection:selections.find(s=>s.key===sister.key)!,
    } : undefined;
    return {answers,selections,events:info.events,unassigned:info.unassigned,prompts,related};
  }

  async function open(profile:Parameters<typeof openPlayerWorld>[0],path=":memory:",gm:OpeningGmOptions={}) {
    const entry=profile.plugins.find(p=>p.module.provides.includes(OPENING_V1));
    if (!entry?.module.provides.includes(OPENING_GRANTS_V1) || !isDeepStrictEqual(entry.config,config))
      throw Error("profile_template_mismatch");
    const context=gmContext(profile,starts,gm);
    const decide=gm.decide??offlineOpeningDirector;
    const game=await openPlayerWorld(profile,path);
    const clock=game.host.service<WorldClockV1>(WORLD_CLOCK_V1)!;
    const opening=game.opening!;
    let pending:{id:string;answers:OpeningAnswers;second:number}|undefined;
    let closed=false;
    let running:AbortController|undefined;
    function cancel(){
      pending=undefined;
      running?.abort();
      running=undefined;
    }
    function preview(input:ProfileInput) {
      cancel();
      if (closed || opening.current()) throw Error("profile_unavailable");
      const {answers,selections,events,unassigned,prompts,related}=prepare(input);
      const checked=opening.preview(answers);
      const audience=reviewProfile(config,checked.answers);
      const {date,time,second}=clock.view();
      pending={id:randomUUID(),answers:structuredClone(checked.answers),second};
      return {id:pending.id,date,time,...checked,selections,events,unassigned,prompts,related,audience};
    }
    return {...game,player:{
      suggest,preview,cancel,
      async propose(input:OpeningRequest,signal?:AbortSignal) {
        cancel();
        if (closed || opening.current()) throw Error("profile_unavailable");
        const request=structuredClone(input);
        const base=prepare({...request,start:request.start??starts[0].id});
        opening.preview(base.answers);
        const view=clock.view();
        const controller=new AbortController();
        running=controller;
        const stop=signal?AbortSignal.any([signal,controller.signal]):controller.signal;
        try {
          const plan=await proposeOpening({
            ...context(view),biography:request.personal.biography??"",
            school:{grade:request.personal.grade,class:request.personal.class,club:request.personal.club},
            ties:ties.map(({id,label})=>({id,label})),
            people:roster.map((person,i)=>({...person,relation:base.selections[i].relation,fixed:base.selections[i].manual})),
            questions:questions.map(({id,label,when})=>({id,label,when})),
            answers:{...Object.fromEntries(base.selections.map(s=>[s.key,s.relation])),...request.followUps},
          },request,decide,stop);
          stop.throwIfAborted();
          if (running!==controller || view.second!==clock.view().second) throw Error("gm_proposal_stale");
          running=undefined;
          const checked=preview(plan.draft);
          for(const row of checked.selections) {
            if(plan.changes.some(change=>change.key===row.key)) row.manual=false;
          }
          return {...plan,...checked};
        } finally {if(running===controller) running=undefined;}
      },
      async confirm(id:string,signal?:AbortSignal) {
        if (!pending || pending.id!==id || closed || opening.current()) throw Error("profile_preview_stale");
        const {answers,second}=pending;
        pending=undefined;
        if (second!==clock.view().second) throw Error("profile_preview_stale");
        return opening.confirm(answers,signal);
      },
      current:opening.current,
    },close(){closed=true;cancel();return game.close();}};
  }
  return {config:structuredClone(config),suggest,open};
}
