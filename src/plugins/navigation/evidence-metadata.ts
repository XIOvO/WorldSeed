import {object,string,type PluginModule} from "../../sdk/index.ts";
import type {EventMetadataProjectorV1} from "../../sdk/services/evidence-events.ts";
export const MOVEMENT_METADATA="world.evidence-metadata.movement.v1";
/** Only confirmed travelers are known witnesses; no inferred origin/destination bystanders. */
export const movementMetadata:PluginModule={id:"evidence-movement-metadata",version:"1.0.0",inject:[],provides:[MOVEMENT_METADATA],apply(ctx,config){
  if(config!==null)throw Error("movement_metadata_config_invalid");
  ctx.provide(MOVEMENT_METADATA,{project(event){const p=object(event.payload);if(event.type!=="move.departed"&&event.type!=="move.arrived")throw Error("movement_metadata_unsupported");const companion=p.companion===null?null:string(p.companion);return {location:string(event.type==="move.departed"?p.from:p.to),audience:companion?[companion]:[],participants:[{kind:"player"},...(companion?[{kind:"actor" as const,actorId:companion}]:[])]};}} satisfies EventMetadataProjectorV1);
}};
