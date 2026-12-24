import {createHash} from "node:crypto";
import type {Json,WorldProfile} from "../../sdk/index.ts";
import {parseStoryTime} from "../../sdk/services/story.ts";
import {STORY_OUTCOMES_V1} from "../../sdk/services/story-lifecycle.ts";
import type {FlagBinding,RuleStoryNode} from "../../sdk/services/story-rules.ts";
import {storyLifecycle} from "../../plugins/story/lifecycle.ts";
import {hookBoard,hookReadiness,READY,OFFERS,ACTIONS,type Hook} from "../../plugins/wsp-hooks/index.ts";
import {evidenceCampus} from "../evidence-campus.ts";
import {boundedCognitionCampus} from "../identity-campus.ts";
import {eventConsumerWorld} from "../event-consumer-campus.ts";
import {withPhone} from "../phone.ts";
import {groupSettledWorld} from "../settled-campus.ts";
import {eventEvidenceWorld} from "../event-evidence-campus.ts";
import {recordedMetadata,RECORDED_METADATA_V1} from "../../plugins/evidence/recorded-metadata.ts";
import {activityClockWorld} from "../activity-clock-campus.ts";
import {withWorldSchedule} from "../scheduled-campus.ts";
import {withWorldOpening} from "../opening-world.ts";
import {withStoryFlags,withStoryRules,withUnifiedStory} from "../story-world.ts";
import {declaredActionWorld} from "../declared-action-campus.ts";
import {withGm} from "../gm-campus.ts";
import {validate,type Pack,type Row} from "./format.ts";
import {describe} from "./store.ts";
import {enrich,type Campaign} from "./growth.ts";
import {origins} from "../../plugins/wsp-origins/index.ts";

type Entry=WorldProfile["plugins"][number];
function unique(rows:Row[]){
  if(rows.some(r=>["__proto__","constructor","prototype"].includes(r.name)) ||
    new Set(rows.map(r=>r.name)).size!==rows.length) throw Error("wsp_ambiguous_name");
}
function baseline(pack:Pack,actors:Row[],at:string){
  const charName=new Map(pack.characters.map(c=>[c.id as string,c.name as string]));
  return actors.map(a=>{
    const entries:Json[]=[{id:"base-"+a.id,kind:"identity",version:1,section:"self-model",
      text:a.description,sourceIds:["base-"+a.id]}];
    for(const row of pack.cif.filter(r=>r.owner===a.id && r.asOf<=at)){
      const section=row.section.toLowerCase().replaceAll(" ","-");
      const known=["self-model","core-schema","needs","values","possible-self","dream","commitment","appraisal","expression"].includes(section);
      entries.push({id:"cif-"+row.id,kind:"identity",version:1,section:known?section:"self-model",
        text:known?row.text:row.section+" · "+row.text,sourceIds:["cif-"+row.id]});
    }
    for(const row of pack.cognitions.filter(r=>r.owner===a.id && r.since<=at)){
      entries.push({id:"belief-"+row.id,kind:"belief",version:1,text:row.belief,sourceIds:["belief-"+row.id]});
    }
    const latestSocial=new Map<string,Row>();
    for(const row of pack.relationships.filter(r=>r.from===a.id && (!r.availableFrom || r.availableFrom<=at))){
      const prev=latestSocial.get(row.to);
      const t=row.availableFrom??"",pt=prev?.availableFrom??"";
      if(!prev || t>pt || (t===pt && String(row.id).startsWith("sm-") && !String(prev.id).startsWith("sm-")))
        latestSocial.set(row.to,row);
    }
    for(const row of latestSocial.values()){
      const targetId=charName.get(row.to);
      if(!targetId) continue;
      entries.push({id:"social-"+row.id,kind:"social",version:1,targetId,text:row.text,sourceIds:["social-"+row.id]});
    }
    return {actorId:a.name,entries,sources:entries.map(e=>({id:(e as {id:string}).id,kind:"authored-baseline"}))};
  });
}

export function runtimeProfile(pack:Pack,presetId:string,decision:Entry,typed:Entry,
  memory?:{generator:Entry;reviewer:Entry;auditor:Entry},campaign?:Campaign):WorldProfile{
  validate(pack);
  const preset=pack.presets.find(p=>p.id===presetId);
  if(!preset||!preset.characters.length||!preset.hooks.length) throw Error("wsp_empty_opening");
  const at:string=preset.at,date=at.slice(0,10),midnight=parseStoryTime(date+"T00:00:00");
  const seconds=(time:string)=>(parseStoryTime(time)-midnight)/1000;
  const actors=pack.characters.filter(a=>preset.characters.includes(a.id));
  unique(actors);unique(pack.locations);
  const place=(id:string)=>pack.locations.find(l=>l.id===id)!.name as string;
  const locations:Record<string,string[]>={},durations:Record<string,Json>={};
  for(const l of pack.locations){
    if(!l.exits||l.exits.includes(l.id)||l.exits.length&&(!l.travelSeconds||l.travelSeconds>86400)) throw Error("wsp_routes_required "+l.id);
    locations[l.name]=l.exits.map(place);
    durations[l.name]=Object.fromEntries(locations[l.name].map(to=>[to,l.travelSeconds]));
  }
  const start=place(preset.location), reachable=new Set([start]);
  for(const from of reachable) for(const to of locations[from]) reachable.add(to);
  const characters=Object.fromEntries(actors.map(a=>[a.name,{profile:a.name,reply:"…",location:place(a.location??preset.location)}]));
  const selected=pack.hooks.filter(h=>preset.hooks.includes(h.id)).sort((a,b)=>b.priority-a.priority||a.id.localeCompare(b.id));
  const owner=new Map<string,string>();
  for(const h of selected) for(const o of h.outcomes) owner.set(o,h.id);
  if(owner.size>18) throw Error("wsp_choice_limit");
  const bindings:FlagBinding[]=pack.flags.filter(f=>f.notice).map(f=>({
    event:"schedule.opened",where:{id:"notice:"+f.notice},flag:f.id,value:true
  }));
  const hooks:Hook[]=[],nodes:RuleStoryNode[]=[],life:Json[]=[];
  for(const h of selected){
    if(!["encounter","milestone","commission"].includes(h.delivery)||h.retryAt||h.cooldownSeconds||h.work||
      !h.participants.includes(h.requester)||!reachable.has(place(h.location))||h.closes<=at)
      throw Error("wsp_unsupported_hook "+h.id);
    const participants=h.participants.map((id:string)=>{
      const actor=actors.find(a=>a.id===id);
      if(!actor||(actor.location??preset.location)!==h.location) throw Error("wsp_actor_position "+id);
      return actor.name;
    });
    const outcomes=pack.outcomes.filter(o=>h.outcomes.includes(o.id));
    const choices=outcomes.map(o=>{
      if(o.result!=="custom"||!o.action||h.title.length+o.action.length+3>90) throw Error("wsp_action_required "+o.id);
      for(const flag of o.setFlags) bindings.push({event:"wsp.chosen",where:{id:h.id,result:o.id},flag,value:true});
      return {value:o.id,label:o.action};
    });
    const all=[...h.requires,...h.excludes].map(flag=>({flag,equals:h.requires.includes(flag)}));
    hooks.push({id:h.id,title:h.title,participants,location:place(h.location),closes:h.closes,priority:h.priority,choices,gates:all,
      ...(memory?{summaries:Object.fromEntries(outcomes.map(o=>[o.id,o.text]))}:{})});
    const requires=h.after.map((id:string)=>{
      if(!owner.has(id)) throw Error("wsp_missing_predecessor "+id);
      return {service:STORY_OUTCOMES_V1,id:owner.get(id)+"-"+id};
    });
    if(new Set(h.after.map((id:string)=>owner.get(id))).size!==requires.length) throw Error("wsp_exclusive_predecessors");
    nodes.push({id:h.id,opens:h.opens,closes:h.closes,...(all.length?{when:{all}}:{}),...(requires.length?{requires}:{})});
    life.push({id:h.id,condition:h.id,attempts:1,deadline:h.closes,effects:[
      {event:"wsp.presented",entity:h.id,effect:"activate"},
      {event:"wsp.waited",entity:h.id,effect:"wait"},
      {event:"wsp.chosen",entity:h.id,effect:"resolve",results:Object.fromEntries(outcomes.map(o=>[o.id,o.text]))}
    ]});
  }
  const base=memory?boundedCognitionCampus(decision,memory.generator,memory.reviewer,memory.auditor):evidenceCampus(decision);
  const cognition={actors:baseline(pack,actors,at)};
  const plans=campaign?actors.map((a,i)=>{
    const plan=enrich(a.name,campaign.draft.relationships.find(r=>r.actor===a.id));
    cognition.actors[i].entries.push(...plan.entries);
    cognition.actors[i].sources.push({id:"opening",kind:"prior-setting"});
    return plan;
  }):[];
  const config:Record<string,Json>={
    navigation:{start,locations},"dialogue-agent":{characters},
    "character-cif":memory?{...cognition,policies:plans.flatMap(p=>p.policies),identityPolicies:plans.map(p=>p.identity),maxIdentityRevisions:3}:cognition
  };
  if(memory) config["daily-memory"]={cognitionSource:"world.context-source.cognition.v1",actors:actors.map(a=>a.name)};
  const mapped={...base,plugins:base.plugins.map(e=>Object.hasOwn(config,e.module.id)?{...e,config:config[e.module.id]}:e)};
  const settled=groupSettledWorld(mapped,durations,date,seconds(at));
  const notices=pack.calendar.filter(n=>n.at>at).map(n=>({id:n.id,title:n.title,at:seconds(n.at)}));
  const shared=campaign?.draft.relationships.filter(r=>r.shared).map(r=>({
    actor:actors.find(a=>a.id===r.actor)!.name,shared:r.shared
  }))??[];
  const tracked=shared.length?["wsp.chosen","origins.remembered"]:["wsp.chosen"];
  const events=eventEvidenceWorld(settled,memory?[{module:{module:recordedMetadata,config:null},
    bindings:tracked.map(eventType=>({eventType,service:RECORDED_METADATA_V1}))}]:[]);
  const maintained=memory?eventConsumerWorld(events,memory.generator,memory.reviewer,memory.auditor):events;
  const timed=withWorldSchedule(activityClockWorld(maintained),{notices,trips:[]});
  const opened=withWorldOpening(timed,{title:preset.title,actors:actors.map(a=>a.name),
    fields:[{id:"name",label:"姓名",kind:"text",maxLength:24}],starts:[{when:{},location:start,grants:[]}]});
  const flags=withStoryFlags(opened,pack.flags.map(f=>({id:f.id,kind:"boolean",
    initial:f.initial||pack.calendar.some(n=>n.id===f.notice&&n.at<=at)})),bindings);
  const managed={...flags,plugins:[...flags.plugins,{module:hookReadiness,config:hooks},
    {module:storyLifecycle(READY),config:{readiness:READY,nodes:life}}]};
  const story=withUnifiedStory(withStoryRules(managed,nodes,{flags:true},[STORY_OUTCOMES_V1]));
  const playable=declaredActionWorld({...story,plugins:[...story.plugins,typed,{module:hookBoard,config:hooks}]},[ACTIONS]);
  const pin=createHash("sha256").update(describe(pack).digest+":"+presetId).digest("hex").slice(0,40);
  const gm=withGm(shared.length?{...playable,plugins:[...playable.plugins,{module:origins,config:shared}]}:playable,[OFFERS]);
  if(!memory) return {...gm,id:"wsp-play-"+pin};
  const contacts=actors.map(a=>({actor:a.name,name:a.name,...(a.outreachHour===undefined?{}:
    {outreach:{hour:a.outreachHour,reason:a.outreachReason}})}));
  const integrated=withPhone(gm,contacts,{templates:[{id:"day",label:"日常",flags:{}}],fallback:"day",
    weekly:[],exceptions:[],activities:[]});
  return {...integrated,id:"wsp-session-"+pin};
}
