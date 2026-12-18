import { DOMAIN_REGISTRY, domainRegistry, object, string, type Json, type PluginModule } from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { NPC_NAVIGATION_V1, type NpcNavigationV1 } from "../../sdk/services/schedule.ts";
import { STORY_V1, parseStoryTime, type StoryV1, type StoryFactsV1 } from "../../sdk/services/story.ts";
import { STORY_FLAGS_V1, type StoryFlagsV1, type StoryConditionV1 } from "../../sdk/services/story-rules.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import type { PlayerCapabilityV1 } from "../../sdk/services/player-capability.ts";

export const SCENE_READY = "world.story-condition.encounter.v1";
export const SCENE_RESULT = "world.story-facts.encounter.v1";
export const SCENE_ACTIONS = "world.player-capability.encounter.v1";

export type Interaction = {
  node: string; location: string; witnesses: string[]; opens: string; closes: string;
  prompt: string; choices: { id: string; label: string }[];
};

function scenes(config: Json) {
  if (!Array.isArray(config) || !config.length || config.length > 32) throw Error("encounter_invalid");
  const nodes = new Map<string,Interaction>();
  const valid = (s:string) => /^[a-z][a-z0-9-]{0,47}$/.test(s) && s !== "constructor";
  const label = (s:string) => string(s).length <= 90;
  for (const item of config) {
    const row = object(item) as unknown as Interaction;
    if (!valid(string(row.node)) || nodes.has(row.node) || !string(row.location) || !label(row.prompt) ||
        parseStoryTime(row.opens) >= parseStoryTime(row.closes) ||
        !Array.isArray(row.witnesses) || row.witnesses.length < 1 || row.witnesses.length > 8 ||
        new Set(row.witnesses.map(string)).size !== row.witnesses.length ||
        !Array.isArray(row.choices) || !row.choices.length || row.choices.length > 18 ||
        row.choices.some(c => !valid(string(c.id)) || !label(c.label)) ||
        new Set(row.choices.map(c=>c.id)).size !== row.choices.length) throw Error("encounter_invalid");
    nodes.set(row.node,row);
  }
  return nodes;
}

// Live co-presence cannot be inferred from a prior visit. Completion comes from a
// committed decision flag, so Story need not depend on the action provider.
export const encounterSignals: PluginModule = {
  id:"encounter-signals", version:"1.0.0", inject:[LOCATION_V1,NPC_NAVIGATION_V1,STORY_FLAGS_V1],
  provides:[SCENE_READY,SCENE_RESULT],
  apply(ctx,config) {
    if (!Array.isArray(config) || config.length<2 || config.length>33) throw Error("encounter_invalid");
    const nodes = new Map<string,{location:string;witnesses:string[]}>();
    for (const item of config) {
      const {node,location,witnesses} = object(item);
      if (nodes.has(string(node)) || !Array.isArray(witnesses) || !witnesses.length) throw Error("encounter_invalid");
      nodes.set(string(node),{location:string(location),witnesses:witnesses.map(string)});
    }
    const location = ctx.get(LOCATION_V1) as LocationV1;
    const people = ctx.get(NPC_NAVIGATION_V1) as NpcNavigationV1;
    const flags = ctx.get(STORY_FLAGS_V1) as StoryFlagsV1;
    ctx.provide(SCENE_READY,{matches(id) {
      const row = nodes.get(id);
      return !!row && location.current() === row.location && row.witnesses.every(a=>people.position(a)===row.location);
    }} satisfies StoryConditionV1);
    ctx.provide(SCENE_RESULT,{occurredAt(id) {
      return nodes.has(id) && flags.definition(id) ? flags.changes(id)[0]?.at ?? null : null;
    }} satisfies StoryFactsV1);
  },
};

export const encounterActions: PluginModule = {
  id:"encounter-actions",version:"1.0.0",inject:[DOMAIN_REGISTRY,STORY_V1,SCENE_READY,WORLD_CLOCK_V1],
  provides:[SCENE_ACTIONS],
  apply(ctx,config) {
    const nodes = scenes(config);
    const story = ctx.get(STORY_V1) as StoryV1;
    const live = ctx.get(SCENE_READY) as StoryConditionV1;
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    for (const node of nodes.keys()) story.status(node);
    function available(state:Json, row:Interaction) {
      const {date,time} = clock.view(), now = date+"T"+time;
      return !Object.hasOwn(object(state),row.node) && now >= row.opens && now < row.closes &&
        story.status(row.node)?.phase === "triggered" && live.matches(row.node);
    }
    const domain = domainRegistry(ctx).register({
      namespace:"encounter", initial:{},
      commands:{"encounter.choose"(state,payload) {
        const p = object(payload), row = nodes.get(string(p.node));
        const choice = row?.choices.find(c=>c.id===p.choice);
        if (!row || !choice || Object.keys(p).length!==2 || !available(state,row)) throw Error("encounter_unavailable");
        const metadata = {location:row.location,audience:[...row.witnesses],
          participants:[{kind:"player"},...row.witnesses.map(actorId=>({kind:"actor",actorId}))]};
        return [{type:"encounter.chosen",payload:{node:row.node,choice:choice.id,action:choice.label,metadata}}];
      }},
      reducers:{"encounter.chosen"(state,payload) {
        const p = object(payload);
        return {...object(state),[string(p.node)]:string(p.choice)};
      }},
    });
    ctx.effect(()=>domain.dispose);
    const active = () => {
      const state = domain.read();
      return [...nodes.values()].filter(row=>available(state,row));
    };
    ctx.provide(SCENE_ACTIONS,{
      namespaces:["encounter"],
      describe:()=>active().map(row=>({id:"encounter."+row.node,description:row.prompt,speech:"forbid",
        fields:[{name:"choice",kind:"choice",description:row.prompt,options:row.choices.map(c=>({value:c.id,label:c.label}))}]})),
      validate(action) {
        return active().some(row=>action.id==="encounter."+row.node && row.choices.some(c=>c.id===action.args.choice));
      },
      plan({action}) {
        const payload = {node:action.id.slice("encounter.".length),choice:action.args.choice};
        return {before:[],after:[{step:{type:"encounter.choose",mode:"sync",payload},candidate:null}],
          seconds:0,minimumSeconds:0,start:null};
      },
    } satisfies PlayerCapabilityV1);
  },
};
