import { PERCEPTION_V1, projectObservation, type PerceptionV1 } from "../../sdk/services/perception.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, string, type Candidate, type Json, type PluginModule } from "../../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../../sdk/services/location.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../../sdk/services/dialogue.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { normalizeAgentObservation } from "../../sdk/services/agent.ts";
import { SCENE_V1, type SceneV1, type ActionCapability } from "../../sdk/services/turn.ts";
import { TRAVEL_V1, type TravelV1 } from "../../sdk/services/timed-action.ts";
import { DIALOGUE_TRANSCRIPT_V1,TRANSCRIPT_CONTEXT_V1,type DialogueTranscriptV1,type DialogueUtterance,type NonspokenInvitation } from "../../sdk/services/dialogue-transcript.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import { PLAYER_DIALOGUE_VIEW_V1, type PlayerDialogueViewV1 } from "../../sdk/services/player-dialogue-view.ts";

export const SPEECH_CAPABILITY = "world.capability.speech.v1";

/** Cold replacement of the dialogue owner; new profile/save, not an overlay writer. */
export function makeDialogue(timed:boolean,group=false,perceived=false,historyLines?:()=>number):PluginModule { return {
  id: "dialogue-agent", version: group?"3.0.0":timed?"2.0.0":"1.0.0", inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, LOCATION_V1,...(perceived?[PERCEPTION_V1]:[]),...(timed?[TRAVEL_V1]:[])], provides: [DIALOGUE_V1, SCENE_V1, SPEECH_CAPABILITY,...(group?[DIALOGUE_TRANSCRIPT_V1,TRANSCRIPT_CONTEXT_V1,PLAYER_DIALOGUE_VIEW_V1]:[])],
  apply(ctx, config) {
    const perception = perceived ? ctx.get(PERCEPTION_V1) as PerceptionV1 : undefined;
    const location = ctx.get(LOCATION_V1) as LocationV1;
    const characters = object(object(config).characters);
    for (const value of Object.values(characters)) {
      const character = object(value); string(character.location); string(character.reply);
      if (typeof character.profile !== "string" || character.profile.length > 4000) throw Error("character_profile_invalid");
    }
    const travel=timed?ctx.get(TRAVEL_V1) as TravelV1:undefined;
    const available = () => travel?travel.visible().filter(id=>Object.hasOwn(characters,id)):Object.keys(characters).filter(id => object(characters[id]).location === location.current()).sort();
    const speak = (actor: string, player: string, reply: string) => {
      const audience = available();
      if (!audience.includes(actor)) throw Error("character_unavailable");
      if (player.length > 4000 || reply.length > 2000) throw Error("dialogue_too_long");
      return [{ type: "talk.spoke", payload: { character: actor, player, reply, location: location.current(), audience } }];
    };
    const domain = domainRegistry(ctx).register({ namespace: "talk", initial: { turns: [],...(group?{transcript:[],invitations:[]}: {}) }, commands: timed?(group?{
      "talk.ambient":(_state,payload)=>{
        const p=object(payload),speaker=string(p.speaker),text=string(p.text),audience=available();
        if(!audience.includes(speaker) || p.location!==location.current() || !text.trim() || text.length>360)
          throw Error("ambient_speech_invalid");
        return [{type:"talk.ambient",payload:{speaker,text,location:location.current(),audience}}];
      }
    }:{}):{
      "talk.say": (_state, payload) => {
        const p = object(payload), actor = string(p.character);
        if (!available().includes(actor)) throw Error("character_unavailable");
        return speak(actor, string(p.text), string(object(characters[actor]).reply));
      },
    }, reducers: { "talk.spoke": (state, payload) => {const p=object(payload);return { ...object(state),turns: [...(object(state).turns as Json[]), payload],...(group?{transcript:[...(object(state).transcript as Json[]),{speaker:null,text:p.player,location:p.location,audience:p.audience},{speaker:p.character,text:p.reply,location:p.location,audience:p.audience}]}:{}) };},...(timed?{"talk.invitation-answered":(state:Json)=>state}:{}),...(group?{
      "talk.ambient":(state:Json,payload:Json)=>({...object(state),transcript:[...(object(state).transcript as Json[]),payload]}),
      "talk.actor-spoke":(state:Json,payload:Json)=>({...object(state),transcript:[...(object(state).transcript as Json[]),payload]}),
      "talk.invited":(state:Json,payload:Json)=>({...object(state),invitations:[...(object(state).invitations as Json[]),payload]}),
    }:{}) } });
    ctx.effect(() => domain.dispose);
    const registry = ctx.get(PREPARED_REGISTRY) as PreparedRegistry;
    const dispose = registry.register("talk.respond", (_state, request, candidate) => {
      const r = object(request), actor = string(r.actor), args = object(candidate);
      if (Object.keys(args).length !== 1) throw Error("action_args_invalid");
      return speak(actor, string(r.text), string(args.text));
    });
    ctx.effect(() => dispose);
    if(timed){
      const release=registry.register("talk.invitation",(_state,request,candidate)=>{
        const r=object(request),a=object(candidate),actor=string(r.actor),destination=string(r.destination);
        if(Object.keys(a).length!==2||typeof a.accepted!=="boolean"||!location.view().exits.includes(destination))throw Error("invitation_invalid");
        const reply=string(a.text);
        return [...speak(actor,string(r.text),reply),{type:"talk.invitation-answered",payload:{actor,destination,accepted:a.accepted}}];
      });
      ctx.effect(()=>release);
    }
    if(group){
      const actorSpeech=(actor:string,text:string)=>{const audience=available();if(!audience.includes(actor)||text.length>2000)throw Error("character_unavailable");return {type:"talk.actor-spoke",payload:{speaker:actor,text,location:location.current(),audience}};};
      const exchange=registry.register("talk.exchange",(_state,request,candidate)=>{
        const r=object(request),actors=r.actors,words=string(r.text),a=object(candidate),replies=a.replies;
        if(!Array.isArray(actors)||actors.length<2||actors.length>8||new Set(actors).size!==actors.length||actors.some(x=>typeof x!=="string"||!available().includes(x))||Object.keys(a).length!==1||!Array.isArray(replies)||replies.length!==actors.length)throw Error("dialogue_group_invalid");
        const texts=replies.map(string);return [...speak(String(actors[0]),words,texts[0]),...actors.slice(1).map((actor,i)=>actorSpeech(String(actor),texts[i+1]))];
      });ctx.effect(()=>exchange);
      const invitation=registry.register("talk.invitation-action",(_state,request,candidate):Candidate[]=>{
        const r=object(request),a=object(candidate),actor=string(r.actor),destination=string(r.destination);
        if(Object.keys(a).length!==2||typeof a.accepted!=="boolean"||!location.view().exits.includes(destination)||!available().includes(actor))throw Error("invitation_invalid");
        return [{type:"talk.invited",payload:{actor,destination,location:location.current(),audience:[actor]}},actorSpeech(actor,string(a.text)),{type:"talk.invitation-answered",payload:{actor,destination,accepted:a.accepted}}];
      });ctx.effect(()=>invitation);
      const transcript:DialogueTranscriptV1={utterances:()=>structuredClone(object(domain.read()).transcript) as unknown as DialogueUtterance[],invitations:()=>structuredClone(object(domain.read()).invitations) as unknown as NonspokenInvitation[]};
      ctx.provide(DIALOGUE_TRANSCRIPT_V1,transcript);
      ctx.provide(TRANSCRIPT_CONTEXT_V1,{read(query){
        if(query.scope!=="actor"||!available().includes(query.actorId)||query.location!==location.current())return [];
        const label = perception?.view(query.actorId).label ?? ((id: string) => id);
        const all=transcript.utterances(),invites=transcript.invitations(),heard=all.filter(u=>u.location===query.location&&u.audience.includes(query.actorId)).slice(-(historyLines?.() ?? 12)),observed=invites.filter(u=>u.location===query.location&&u.audience.includes(query.actorId)).slice(-4);
        const recentActualUtterances=heard.map(u=>({speaker:u.speaker === null ? null : label(u.speaker),text:u.text.slice(0,400)}));
        const recentNonspokenInvitations=observed.map(u=>({actor:label(u.actor),destination:u.destination}));
        const encode=()=>JSON.stringify({recentActualUtterances,recentNonspokenInvitations});
        let text=encode();
        while(text.length>16000 && recentActualUtterances.length>1){
          recentActualUtterances.shift();
          text=encode();
        }
        return heard.length||observed.length?[{id:"actual-utterances",revision:`${all.length}:${invites.length}`,audience:{kind:"actor",actorId:query.actorId},stability:"dynamic",priority:90,required:false,text}]:[];
      }} satisfies ContextSourceV1);
    }
    const turns = () => (object(domain.read()).turns as Json[]).map(object);
    const publicTurn = (turn: Record<string, Json>) => ({ character: string(turn.character), player: string(turn.player), reply: string(turn.reply) });
    if (group) ctx.provide(PLAYER_DIALOGUE_VIEW_V1, {
      recent() {
        const here = location.current();
        // Only the owner-certified talk.spoke exchanges contain a player
        // utterance. Raw NPC transcript entries do not enter this projection.
        return turns().filter(turn => turn.location === here).slice(-4).map(publicTurn);
      },
    } satisfies PlayerDialogueViewV1);
    const dialogue: DialogueV1 = { available, history: () => turns().map(publicTurn) };
    const scene: SceneV1 = { observe(actor, text) {
      const visible = available();
      if (!visible.includes(actor)) throw Error("character_unavailable");
      const raw = normalizeAgentObservation({ self: { id: actor, profile: String(object(characters[actor]).profile) }, scene: { location: location.current(), visibleCharacterIds: visible }, playerText: text,
        // The configurable group transcript already includes both speakers.
        // Repeating paired turns would bypass the line limit in legacy prompts.
        recentPublicDialogue: historyLines && group ? [] : turns().filter(t => t.location === location.current() && Array.isArray(t.audience) && t.audience.includes(actor)).slice(-12).map(publicTurn) });
      return perception ? projectObservation(perception.view(actor), raw) : raw;
    } };
    // Legacy single-owner turn execution must not bypass the clock in the opt-in composition.
    const capability: ActionCapability = { commandType: "talk.respond", descriptor: { id: "dialogue.speak.v1", description: "Speak aloud to the current scene", fields: [{ name: "text", description: "Spoken text", maxLength: 2000 }] }, available: o => !timed&&available().includes(o.actor) };
    ctx.provide(DIALOGUE_V1, dialogue); ctx.provide(SCENE_V1, scene); ctx.provide(SPEECH_CAPABILITY, capability);
  },
}; }
export const agentDialogue=makeDialogue(false);
export const timedAgentDialogue=makeDialogue(true);
export const groupTimedAgentDialogue=makeDialogue(true,true);
export const perceivedGroupDialogue = makeDialogue(true, true, true);
