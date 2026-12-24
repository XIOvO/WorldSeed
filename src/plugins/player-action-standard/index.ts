import { PERCEPTION_V1, type PerceptionV1 } from "../../sdk/services/perception.ts";
import { CHARACTER_REPLY_V1, CHARACTER_STATE_SOURCE, UPDATE_CHARACTER_STATE, parseStateDelta, type StateDelta, type CharacterReplyV1 } from "../../sdk/services/character-state.ts";
import type { DialogueTranscriptV1 } from "../../sdk/services/dialogue-transcript.ts";
import type {PluginModule} from "../../sdk/index.ts";
import {LOCATION_V1,type LocationV1} from "../../sdk/services/location.ts";
import {DIALOGUE_V1,type DialogueV1} from "../../sdk/services/dialogue.ts";
import {TURN_V1,validateChoice,type TurnV1,type ActionDescriptor} from "../../sdk/services/turn.ts";
import {ACTIVITY_CLOCK_V1,type ActivityClockV1} from "../../sdk/services/activity-clock.ts";
import {TRAVEL_ACTIVITY_V1,type TravelActivityV1} from "../../sdk/services/travel-activity.ts";
import {SPEECH_DURATION_V1,type SpeechDurationV1} from "../../sdk/services/world-clock.ts";
import {DIALOGUE_TRANSCRIPT_V1} from "../../sdk/services/dialogue-transcript.ts";
import {PLAYER_DIALOGUE_VIEW_V1,type PlayerDialogueViewV1} from "../../sdk/services/player-dialogue-view.ts";
import type {CapabilityInput,PlayerCapabilityV1,PlayerCapabilityDescriptor,PlayerActionPlan,ActionPlanStep} from "../../sdk/services/player-capability.ts";

export const NAV_ACTIONS="world.player-capability.navigation.v1",TIME_ACTIONS="world.player-capability.time.v1",SPEECH_ACTIONS="world.player-capability.dialogue.v1";
const empty=():PlayerActionPlan=>({before:[],after:[],seconds:0,minimumSeconds:0,start:null});
const SPEAK:ActionDescriptor={id:"dialogue.speak.v1",description:"Speak aloud to the current scene",fields:[{name:"text",description:"Spoken reply",maxLength:2000}]};
function duration(estimator:SpeechDurationV1,clock:ActivityClockV1,words:string[]){const n=estimator.seconds(words);if(!Number.isSafeInteger(n)||n<0)throw Error("speech_duration_invalid");const seconds=Math.max(1,n),now=clock.view(),remaining=Math.min((Math.floor(now.second/86400)+1)*86400-now.second,now.activity?now.activity.endSecond-now.second:Infinity);if(seconds>remaining)throw Error("speech_boundary_exceeded");return seconds;}
function field(name:string,description:string,values:readonly string[]){
  if(values.length>18)return {name,description,kind:"literal" as const,maxLength:160};
  return {name,description,kind:"choice" as const,options:values.map(value=>({value,label:value}))};}

/** Dialogue capability bridge, uses existing prepared owner and independently selected decision provider. */
function createSpeechPlayerActions(useProvisionalDialogue: boolean, withState = false, perceived = false): PluginModule {
  const version = withState ? (useProvisionalDialogue ? "1.3.0" : "1.2.0") : (useProvisionalDialogue ? "1.1.0" : "1.0.0");
  const extra = withState ? [CHARACTER_STATE_SOURCE, CHARACTER_REPLY_V1, DIALOGUE_TRANSCRIPT_V1] : [];
  return { id: "player-actions-dialogue", version,
    inject: [DIALOGUE_V1, TURN_V1, ACTIVITY_CLOCK_V1, SPEECH_DURATION_V1, PLAYER_DIALOGUE_VIEW_V1, ...extra, ...(perceived ? [PERCEPTION_V1] : [])],
    provides: [SPEECH_ACTIONS], apply(ctx) {
  const perception = perceived ? ctx.get(PERCEPTION_V1) as PerceptionV1 : undefined;
  const dialogue = ctx.get(DIALOGUE_V1) as DialogueV1;
  const turn = ctx.get(TURN_V1) as TurnV1;
  const clock = ctx.get(ACTIVITY_CLOCK_V1) as ActivityClockV1;
  const estimator = ctx.get(SPEECH_DURATION_V1) as SpeechDurationV1;
  const playerView = ctx.get(PLAYER_DIALOGUE_VIEW_V1) as PlayerDialogueViewV1;
  const responder = withState ? ctx.get(CHARACTER_REPLY_V1) as CharacterReplyV1 : undefined;
  const transcript = withState ? ctx.get(DIALOGUE_TRANSCRIPT_V1) as DialogueTranscriptV1 : undefined;
  function participants(input: Readonly<CapabilityInput>): string[] {
    const visible = dialogue.available();
    const actors = input.recipients.length ? [...input.recipients] : visible.length === 1 ? [visible[0]] : [];
    if (!input.speech || !actors.length || actors.some(actor => !visible.includes(actor))) throw Error("dialogue_recipient_required");
    return actors;
  }
  ctx.provide(SPEECH_ACTIONS,{namespaces:withState ? ["talk","character-state"] : ["talk"],describe:()=>dialogue.available().length?[{id:"dialogue.speak",description:"Speak to present characters",fields:[],speech:"handled",speechOnly:true}]:[],context:()=>({visibleCharacters:dialogue.available(),recentDialogue:playerView.recent().slice(-4).map(t=>({character:t.character,player:t.player.slice(0,400),reply:t.reply.slice(0,400)}))}),validate:a=>a.id==="dialogue.speak"&&dialogue.available().length>0,
    participants,
    async plan(i,signal){
      const actors = participants(i), words = i.speech!;
      const previousLines = transcript?.utterances().length;
      const updates: StateDelta[] = [];
      const draft: { speaker: string; text: string }[] = [];
      let scene: string | undefined;
      for (const actor of actors) {
        signal?.throwIfAborted();
        const observation = turn.observe(actor, words);
        if (observation.self.id !== actor) throw Error("observation_actor_mismatch");
        if (useProvisionalDialogue) {
          scene ??= observation.scene.location;
          if (observation.scene.location !== scene) throw Error("dialogue_scene_changed");
          const label = perception?.view(actor).label ?? ((id: string) => id);
          observation.provisionalDialogue = draft.map(line => ({ ...line, speaker: label(line.speaker) }))
            .filter(line => observation.scene.visibleCharacterIds.includes(line.speaker));
        }
        const result = responder ? await responder.reply(observation, [structuredClone(SPEAK)], signal) : undefined;
        signal?.throwIfAborted();
        if (responder && !result) throw Error("character_reply_invalid");
        const choice = validateChoice(result ? result.choice : await turn.decide(observation, [SPEAK], signal), [SPEAK]);
        if (result) updates.push(parseStateDelta(result.changes));
        draft.push({ speaker: actor, text: choice.args.text });
      }
      const replies = draft.map(line => line.text);
      const before: ActionPlanStep[] = actors.length === 1
        ? [{ step: { type: "talk.respond", mode: "prepared", payload: { actor: actors[0], text: words } }, candidate: { text: replies[0] } }]
        : [{ step: { type: "talk.exchange", mode: "prepared", payload: { actors, text: words } }, candidate: { replies } }];
      const seconds = duration(estimator, clock, [words, ...replies]);
      const after: ActionPlanStep[] = [];
      if (previousLines !== undefined && updates.some(delta => Object.keys(delta).length)) {
        after.push({ step: { type: UPDATE_CHARACTER_STATE, mode: "prepared", payload: { actors, before: previousLines } }, candidate: updates });
      }
      return {...empty(),before,after,seconds,minimumSeconds:seconds};
    }} satisfies PlayerCapabilityV1);
}};
}

export function perceivedSpeech(base: PluginModule): PluginModule {
  if (base === continuousSpeechPlayerActions) return createSpeechPlayerActions(true, false, true);
  if (base === statefulGroupSpeechPlayerActions) return createSpeechPlayerActions(true, true, true);
  if (base === speechPlayerActions || base === statefulSpeechPlayerActions) return base;
  throw Error("perception_speech_invalid");
}

export const speechPlayerActions = createSpeechPlayerActions(false);
export const continuousSpeechPlayerActions = createSpeechPlayerActions(true);
export const statefulSpeechPlayerActions = createSpeechPlayerActions(false, true);
export const statefulGroupSpeechPlayerActions = createSpeechPlayerActions(true, true);

/** Navigation declares its own dynamic choices and invitation-specific domain flow. */
export const navigationPlayerActions:PluginModule={id:"player-actions-navigation",version:"1.0.0",inject:[LOCATION_V1,DIALOGUE_V1,TURN_V1,ACTIVITY_CLOCK_V1,TRAVEL_ACTIVITY_V1,SPEECH_DURATION_V1,DIALOGUE_TRANSCRIPT_V1],provides:[NAV_ACTIONS],apply(ctx){
  const location=ctx.get(LOCATION_V1) as LocationV1,dialogue=ctx.get(DIALOGUE_V1) as DialogueV1,turn=ctx.get(TURN_V1) as TurnV1,clock=ctx.get(ACTIVITY_CLOCK_V1) as ActivityClockV1,travel=ctx.get(TRAVEL_ACTIVITY_V1) as TravelActivityV1,estimator=ctx.get(SPEECH_DURATION_V1) as SpeechDurationV1;
  const describe=():PlayerCapabilityDescriptor[]=>{const exits=location.view().exits,actors=dialogue.available();if(clock.view().activity||!exits.length)return [];const rows:PlayerCapabilityDescriptor[]=[{id:"navigation.move",description:"Travel alone to a reachable destination",fields:[field("destination","Destination of travel",exits)],speech:"separate"}];if(actors.length)rows.push({id:"navigation.invite",description:"Invite a specific present companion to travel together",fields:[field("destination","Destination of joint travel",exits),field("companion","Invited companion",actors)],speech:"handled"});return rows;};
  function participants(input: Readonly<CapabilityInput>): string[] {
    if (input.action.id !== "navigation.invite") return [];
    const { companion } = input.action.args;
    if (input.recipients.length && (input.recipients.length !== 1 || input.recipients[0] !== companion)) throw Error("dialogue_recipient_required");
    return [companion];
  }
  // This scope is owned by one mounted game. The web save lock serializes the entire journey.
  let trip:{actor:string;path:string[];index:number;approved:boolean}|undefined;
  async function withItinerary<T>(actor:string,path:string[],run:()=>Promise<T>){
    if(trip || !path.length || path.length>10)throw Error("invalid_itinerary");
    trip={actor,path:[...path],index:0,approved:false};
    try{return await run()}finally{trip=undefined}
  }
  ctx.provide(NAV_ACTIONS,{...{withItinerary},namespaces:["move","talk"],describe,
  parseLiteral(_id,key,input){
    const values=key==="destination"?location.view().exits:dialogue.available();
    const matches=values.filter(v=>input.includes(v));
    return matches.length===1?matches[0]:undefined;
  },context:()=>({location:location.view().location,exits:location.view().exits}),validate(a){return describe().some(d=>d.id===a.id)&&location.view().exits.includes(a.args.destination)&&(a.id!=="navigation.invite"||dialogue.available().includes(a.args.companion));},participants,async plan(i,signal){
    const {destination,companion}=i.action.args;let before:ActionPlanStep[]=[],seconds=0,accepted=true;
    const leg=trip && trip.actor===companion && trip.path[trip.index]===destination &&
      (!trip.index || location.current()===trip.path[trip.index-1]) ? trip : undefined;
    if(trip && !leg)throw Error("itinerary_changed");
    if(i.action.id==="navigation.invite" && !leg?.approved){
      const target=leg?.path.at(-1)??destination;
      participants(i);const words=i.speech,o=turn.observe(companion,words??(i.input||"Player invites you to travel together (non-spoken action)."));if(o.self.id!==companion)throw Error("observation_actor_mismatch");
      const mode=words===null?" The input is a non-spoken action; never claim the player spoke.":"",descriptors=[{id:"travel.accept.v1",description:`Independently accept the invitation to ${target}.${mode}`,fields:SPEAK.fields},{id:"travel.refuse.v1",description:`Independently decline the invitation to ${target}.${mode}`,fields:SPEAK.fields}];
      const c=validateChoice(await turn.decide(o,descriptors,signal),descriptors);accepted=c.capability==="travel.accept.v1";seconds=duration(estimator,clock,words===null?[c.args.text]:[words,c.args.text]);before=[{step:{type:words===null?"talk.invitation-action":"talk.invitation",mode:"prepared",payload:{actor:companion,text:words,destination}},candidate:{text:c.args.text,accepted}}];
    }
    if(leg && accepted){leg.approved=true;leg.index++;}
    const start=accepted?travel.start(i.requestId,destination):null;return {...empty(),before,after:accepted?[{step:{type:"move.depart",mode:"sync",payload:{id:i.requestId,destination,companion:i.action.id==="navigation.invite"?companion:null}},candidate:null}]:[],seconds,minimumSeconds:seconds,start,...(i.action.id==="navigation.invite"?{result:{invitation:accepted?"accepted":"refused"}}:{})};
  }} satisfies PlayerCapabilityV1);
}};

function waitSeconds(text:string):string|undefined {const hits=[...text.normalize("NFKC").matchAll(/(?<![\d.\-−])([1-9]\d{0,4})\s*(小时|小時|時間|分钟|分鐘|分間|分|秒钟|秒鐘|秒|hours?|minutes?|seconds?|min|sec)(?![A-Za-z\d])/gi)];if(hits.length!==1)return undefined;const unit=hits[0][2].toLowerCase(),factor=["小时","小時","時間","hour","hours"].includes(unit)?3600:["分钟","分鐘","分間","分","minute","minutes","min"].includes(unit)?60:1,n=Number(hits[0][1])*factor;return n>0&&n<=86400?String(n):undefined;}
export const timePlayerActions:PluginModule={id:"player-actions-time",version:"1.0.0",inject:[ACTIVITY_CLOCK_V1],provides:[TIME_ACTIONS],apply(ctx){const clock=ctx.get(ACTIVITY_CLOCK_V1) as ActivityClockV1;ctx.provide(TIME_ACTIONS,{namespaces:[],describe(){const rows:PlayerCapabilityDescriptor[]=[{id:"time.wait",description:"Wait for an explicitly stated duration",fields:[{name:"seconds",description:"Explicit duration in the original input",kind:"literal",maxLength:5}],speech:"separate"}];if(clock.view().activity)rows.push({id:"time.continue",description:"Continue the current activity until its boundary",fields:[],speech:"separate"});return rows;},parseLiteral:(_id,_f,input)=>waitSeconds(input),validate:a=>a.id==="time.wait"?/^[1-9]\d{0,4}$/.test(a.args.seconds)&&Number(a.args.seconds)<=86400:a.id==="time.continue"&&!!clock.view().activity,plan(i){const now=clock.view(),seconds=i.action.id==="time.wait"?Number(i.action.args.seconds):now.activity!.endSecond-now.second;return {...empty(),seconds,maxConcurrentSeconds:seconds};}} satisfies PlayerCapabilityV1);}};
