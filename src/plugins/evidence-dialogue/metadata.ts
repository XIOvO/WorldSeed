import {object,string,type PluginModule} from "../../sdk/index.ts";
import type {EventMetadataProjectorV1,EventParticipant} from "../../sdk/services/evidence-events.ts";
export const DIALOGUE_METADATA="world.evidence-metadata.dialogue.v1";
const player:EventParticipant={kind:"player"};
const actor=(actorId:string):EventParticipant=>({kind:"actor",actorId});
/** Only dialogue-domain code knows the meaning of these committed payloads. */
export const dialogueMetadata:PluginModule={id:"evidence-dialogue-metadata",version:"1.0.0",inject:[],provides:[DIALOGUE_METADATA],apply(ctx,config){
  if(config!==null)throw Error("dialogue_metadata_config_invalid");
  ctx.provide(DIALOGUE_METADATA,{project(event){const p=object(event.payload);
    if(event.type==="talk.spoke"||event.type==="talk.actor-spoke"||event.type==="talk.invited"){
      const speaker=string(event.type==="talk.spoke"?p.character:event.type==="talk.actor-spoke"?p.speaker:p.actor),location=string(p.location);
      if(!Array.isArray(p.audience)||!p.audience.includes(speaker))throw Error("dialogue_metadata_invalid");const audience=p.audience.map(a=>string(a));
      return {location,audience,participants:[...(event.type==="talk.actor-spoke"?[]:[player]),actor(speaker)]};
    }
    if(event.type==="talk.invitation-answered"){const id=string(p.actor);return {location:null,audience:[id],participants:[player,actor(id)]};}
    throw Error("dialogue_metadata_unsupported");
  }} satisfies EventMetadataProjectorV1);
}};
