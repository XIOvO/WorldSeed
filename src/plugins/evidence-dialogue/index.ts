import { object, type PluginModule } from "../../sdk/index.ts";
import type { EvidenceDraft, EvidenceProjectorV1 } from "../../sdk/services/evidence.ts";

export const DIALOGUE_EVIDENCE_PROJECTOR = "world.evidence-projector.dialogue.v1";
export const ACTOR_SPEECH_PROJECTOR = "world.evidence-projector.actor-speech.v1";

export const actorSpeechEvidence:PluginModule={id:"evidence-actor-speech",version:"1.0.0",inject:[],provides:[ACTOR_SPEECH_PROJECTOR],apply(ctx,config){
  if(config!==null)throw Error("evidence_dialogue_config_invalid");
  ctx.provide(ACTOR_SPEECH_PROJECTOR,{project(event){
    if(event.type!=="talk.actor-spoke")throw Error("evidence_source_unsupported");
    const p=object(event.payload),valid=(v:unknown,max:number):v is string=>typeof v==="string"&&!!v.trim()&&v.length<=max;
    if(!valid(p.speaker,160)||!valid(p.text,2000)||!valid(p.location,160)||!Array.isArray(p.audience)||!p.audience.length||p.audience.length>128||!p.audience.every(a=>valid(a,160))||new Set(p.audience).size!==p.audience.length||!p.audience.includes(p.speaker))throw Error("evidence_dialogue_event_invalid");
    const speaker=p.speaker,text=p.text,location=p.location;
    return p.audience.map(recipientId=>({recipientId,slot:"actor-speech",kind:"utterance",speaker:{kind:"actor",actorId:speaker},text,location}));
  }} satisfies EvidenceProjectorV1);
}};

/** This adapter interprets only the existing dialogue owner's committed event vocabulary. */
export const dialogueEvidence: PluginModule = {
  id: "evidence-dialogue", version: "1.0.0", inject: [], provides: [DIALOGUE_EVIDENCE_PROJECTOR],
  apply(ctx, config) {
    if (config !== null) throw Error("evidence_dialogue_config_invalid");
    const projector: EvidenceProjectorV1 = { project(event) {
      if (event.type !== "talk.spoke") throw Error("evidence_source_unsupported");
      const p = object(event.payload);
      const valid = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max;
      if (!valid(p.character, 160) || !valid(p.player, 4000) || !valid(p.reply, 2000) || !valid(p.location, 160) || !Array.isArray(p.audience) || !p.audience.length || p.audience.length > 128 || !p.audience.every(a => valid(a, 160)) || new Set(p.audience).size !== p.audience.length || !p.audience.includes(p.character)) throw Error("evidence_dialogue_event_invalid");
      const { character, player, reply, location } = p;
      return p.audience.flatMap((recipientId): EvidenceDraft[] => [
        { recipientId, slot: "player-speech", kind: "utterance", speaker: { kind: "player" }, text: player, location },
        { recipientId, slot: "actor-speech", kind: "utterance", speaker: { kind: "actor", actorId: character }, text: reply, location },
      ]);
    } };
    ctx.provide(DIALOGUE_EVIDENCE_PROJECTOR, projector);
  },
};
