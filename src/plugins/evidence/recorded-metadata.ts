import {object,type PluginModule} from "../../sdk/index.ts";
import type {EventMetadata,EventMetadataProjectorV1} from "../../sdk/services/evidence-events.ts";
export const RECORDED_METADATA_V1="world.evidence-metadata.recorded.v1";

/** New domains can emit the standard metadata envelope directly; no custom projector required. */
export const recordedMetadata:PluginModule={id:"evidence-recorded-metadata",version:"1.0.0",inject:[],provides:[RECORDED_METADATA_V1],apply(ctx,config){
  if(config!==null)throw Error("recorded_metadata_config_invalid");
  ctx.provide(RECORDED_METADATA_V1,{project(event){return object(object(event.payload).metadata) as unknown as EventMetadata;}} satisfies EventMetadataProjectorV1);
}};
