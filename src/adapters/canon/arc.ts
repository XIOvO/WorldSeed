import { object, type Json, type WorldProfile } from "../../sdk/index.ts";
import { COMMISSION_ACTIONS_V1, COMMISSION_FACTS_V1, COMMISSION_OPPORTUNITY_V1 } from "../../sdk/services/commission.ts";
import { parseStoryTime } from "../../sdk/services/story.ts";
import type { FlagDefinition, FlagBinding, RuleStoryNode, StoryCondition } from "../../sdk/services/story-rules.ts";
import { castContext } from "../../plugins/canon-context/index.ts";
import { encounterActions, encounterSignals, SCENE_ACTIONS, SCENE_READY, SCENE_RESULT,
  type Interaction } from "../../plugins/canon-interaction/index.ts";
import { commission } from "../../plugins/commission/index.ts";
import { storyCommissionOpportunity } from "../../plugins/commission/opportunity.ts";
import { withStoryFlags, withStoryRules } from "../../worlds/story-world.ts";
import { withGm } from "../../worlds/gm-campus.ts";
import { declaredActionWorld } from "../../worlds/declared-action-campus.ts";
import { withCifCatalog } from "../cif-catalog.ts";
import { readCanon, readEvent, readSettings, mountCanon, type CanonOpening, type CanonScene } from "./runtime.ts";

export type CastEntry = { selected: CanonOpening; cif: string; settings: string[] };
export type FollowUp = Omit<Interaction,"location"> & {
  event: string;
  after: { commission:"completed"|"declined" } | { node:string; choice:string };
};
export interface CanonArc {
  opening: Json;
  cast: CastEntry[];
  offer: NonNullable<CanonScene["offer"]> & { member:string; openingAnswers?:Record<string,string> };
  followUps: FollowUp[];
}

function plugin(world: WorldProfile,id:string) {
  const matches = world.plugins.filter(p=>p.module.id===id);
  if (matches.length!==1) throw Error("canon_base_invalid");
  return matches[0];
}

// Each release is verified independently. Keep the roster and policies of the trusted
// world, replace only the actor entries and profiles. Never load the editorial database.
function loadCast(base:WorldProfile,cast:CastEntry[]) {
  const owner = plugin(base,"character-cif"), config = object(owner.config);
  const roster = config.actors;
  const people = object(object(plugin(base,"dialogue-agent").config).characters);
  const first = cast[0]?.selected;
  if (cast.length<2 || cast.length>32 || !Array.isArray(roster) || roster.length!==cast.length ||
      new Set(cast.map(e=>e.selected.actor)).size!==cast.length) throw Error("canon_cast_invalid");
  const actors:Json[] = [], cif04:Json[] = [];
  let clock:WorldProfile["plugins"][number] | undefined;
  for (const person of roster) {
    const id = object(person).actorId;
    const entry = cast.find(e=>e.selected.actor===id);
    if (!entry || typeof id!=="string" || !Object.hasOwn(people,id)) throw Error("canon_actor_mismatch");
    const {selected:s,cif} = entry;
    if (s.digest!==first.digest || s.route!==first.route || s.through!==first.through ||
        s.source!==first.source || !s.pin.scenarioId || s.pin.scenarioId!==first.pin.scenarioId)
      throw Error("canon_stage_mismatch");
    const single = {...base,plugins:base.plugins.map(p=>p===owner ?
      {...p,config:{...config,actors:[person]}} : p)};
    const world = withCifCatalog(single,cif,s.pin);
    const current = plugin(world,"day-clock");
    if (clock && JSON.stringify(clock.config)!==JSON.stringify(current.config)) throw Error("canon_clock_mismatch");
    clock = current;
    const data = object(plugin(world,"character-cif").config);
    if (!Array.isArray(data.actors) || !Array.isArray(data.cif04) || data.cif04.length!==1 ||
        object(data.cif04[0]).actorId!==id) throw Error("canon_actor_mismatch");
    actors.push(data.actors[0]);
    cif04.push(data.cif04[0]);
  }
  return {...base,plugins:base.plugins.map(p=>p===owner ? {...p,config:{...config,actors,cif04}} :
    p.module.id==="day-clock" ? clock! : p)};
}

function prerequisite(row:FollowUp, prior: Map<string,FollowUp>, offer:CanonArc["offer"]): StoryCondition {
  if ("commission" in row.after) {
    if (row.after.commission==="completed") return {node:offer.node,phase:"completed"};
    if (row.after.commission==="declined")
      return {fact:{service:COMMISSION_FACTS_V1,id:offer.task+"-declined"}};
  } else {
    const {node,choice} = row.after;
    if (prior.get(node)?.choices.some(c=>c.id===choice)) return {flag:node,equals:choice};
  }
  throw Error("canon_dependency_invalid");
}

function singleDay(window: {opens:string;closes:string}) {
  const day = Math.floor(parseStoryTime(window.opens)/86400000);
  if (Math.floor((parseStoryTime(window.closes)-1)/86400000)!==day) throw Error("canon_anchor_invalid");
  return day;
}

/** One GM request, followed by player decisions. Literary order constrains dates,
 * never the answers, audience or outcomes of this playthrough. */
export function composeCanonArc(base:WorldProfile, canon:string, arc:CanonArc): WorldProfile {
  const {cast,offer,followUps} = arc;
  const loaded = loadCast(base,cast);
  const first = cast[0].selected;
  const actors = cast.map(row=>row.selected.actor);
  if (!actors.includes(offer.member) || !actors.includes(offer.requester) ||
      !followUps.length || followUps.length>32) throw Error("canon_arc_invalid");
  const locations = object(object(plugin(base,"navigation").config).locations);
  const definitions:FlagDefinition[] = [], bindings:FlagBinding[] = [], rules:RuleStoryNode[] = [];
  const scenes:Interaction[] = [];
  const {board,grants} = readCanon(canon,first,db=>{
    const grants = cast.map(({selected,settings})=>({actor:selected.actor,pin:selected.pin.digest,
      facts:readSettings(db,selected,settings)}));
    const root = readEvent(db,first,offer,[offer.member,offer.requester]);
    if (![root.location,offer.work].every(key=>Object.hasOwn(locations,key))) throw Error("canon_location_missing");
    const prior = new Map<string,FollowUp>();
    const used = new Set([offer.event]);
    for (const row of followUps) {
      const {node,opens,closes,witnesses,prompt,choices} = row;
      if (node===offer.node || prior.has(node) || used.has(row.event) ||
          witnesses.some(id=>!actors.includes(id))) throw Error("canon_followup_invalid");
      const event = readEvent(db,first,row,witnesses);
      if (!Object.hasOwn(locations,event.location)) throw Error("canon_location_missing");
      const condition = prerequisite(row,prior,offer);
      // A sibling on another branch cannot serve as a calendar anchor.
      const parent = "commission" in row.after ? offer : prior.get(row.after.node)!;
      if (event.anchor!==parent.event || opens<parent.opens ||
          (event.days!==null && singleDay(row)-singleDay(parent)!==event.days))
        throw Error("canon_anchor_invalid");
      definitions.push({id:node,kind:"enum",values:choices.map(c=>c.id)});
      for (const {id} of choices) bindings.push({event:"encounter.chosen",flag:node,where:{node,choice:id},value:id});
      scenes.push({node,opens,closes,location:event.location,witnesses,prompt,choices});
      rules.push({id:node,opens,closes,when:{all:[condition,{current:{service:SCENE_READY,id:node}}]},
        completion:{service:SCENE_RESULT,id:node}});
      prior.set(node,row);
      used.add(row.event);
    }
    return {board:root.location,grants};
  });
  const {member,requester,node,task,title,work,profile,motive,opens,closes} = offer;
  const mounted = mountCanon(loaded,arc.opening,["commission.received","encounter.chosen"],{actors},
    {module:castContext,config:{cast:grants,revision:first.digest,source:first.source,route:first.route,
      through:first.through,scenario:first.pin.scenarioId!,task,events:followUps.map(f=>f.event)}},true);
  const gated = withStoryFlags({...mounted,plugins:[...mounted.plugins,{
    module:commission,config:{id:task,title,member,requester,board,work,profile,motive},
  }]},definitions,bindings);
  // The shared capability catalog holds 18 actions. Six slots cover standard
  // actions and the commission. Count only compatible branches at a given instant.
  for (const instant of scenes) {
    const width = new Map<string,number>();
    for (const row of [...followUps].reverse()) {
      const current = scenes.find(s=>s.node===row.node)!;
      const here = current.location===instant.location && current.opens<=instant.opens && instant.opens<current.closes;
      const peak = Math.max(here ? 1 : 0,...row.choices.map(c=>width.get(row.node+"."+c.id) ?? 0));
      const key = "commission" in row.after ? row.after.commission : row.after.node+"."+row.after.choice;
      width.set(key,(width.get(key) ?? 0)+peak);
    }
    if (Math.max(...width.values())>12) throw Error("canon_too_many_simultaneous_choices");
  }
  const config = structuredClone(scenes);
  const presence = [{node,location:board,witnesses:[requester,member]},
    ...config.map(({node,location,witnesses})=>({node,location,witnesses}))];
  const story = withStoryRules({...gated,plugins:[...gated.plugins,{
    module:encounterSignals,config:presence,
  }]},[{id:node,opens,closes,...(offer.openingAnswers ? {openingAnswers:offer.openingAnswers} : {}),
    when:{current:{service:SCENE_READY,id:node}},
    completion:{service:COMMISSION_FACTS_V1,id:task}},...rules],
    {flags:true,conditionServices:[SCENE_READY]},[COMMISSION_FACTS_V1,SCENE_RESULT]);
  const playable = declaredActionWorld({...story,plugins:[...story.plugins,{module:encounterActions,config}]},
    [COMMISSION_ACTIONS_V1,SCENE_ACTIONS]);
  return withGm({...playable,plugins:[...playable.plugins,{
    module:storyCommissionOpportunity,config:{node,closes,sourceEvent:offer.event},
  }]},[COMMISSION_OPPORTUNITY_V1]);
}
