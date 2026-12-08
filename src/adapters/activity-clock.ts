import type {Json} from "../sdk/index.ts";
import type {GroupStep} from "../sdk/services/atomic-group.ts";
import {ACTIVITY_CLOCK_V1,DURATION_SETTLE,validCompletionService,type ActivityClockV1,type ActivityCompletionV1,type ActivityStart} from "../sdk/services/activity-clock.ts";

interface ActivityHost {service<T>(name:string):T|undefined;}
/** Trusted application planner, no world writes and no domain-specific event or command branches. */
export function planActivityDuration(host:ActivityHost,seconds:number,minimumSeconds=0,start:ActivityStart|null=null){
  const clock=host.service<ActivityClockV1>(ACTIVITY_CLOCK_V1);if(!clock)throw Error("activity_clock_missing");
  if(!Number.isSafeInteger(seconds)||seconds<0||!Number.isSafeInteger(minimumSeconds)||minimumSeconds<0||minimumSeconds>seconds||(!seconds&&!start))throw Error("clock_duration_invalid");
  const now=clock.view(),a=now.activity;
  const resolve=(name:string)=>{if(!validCompletionService(name))throw Error("activity_completion_invalid");const service=host.service<ActivityCompletionV1>(name);if(!service)throw Error("activity_completion_missing");if(!/^[a-z][a-z0-9-]*$/.test(service.namespace)||service.namespace==="clock")throw Error("activity_completion_invalid");return service;};
  if(start){if(a)throw Error("activity_in_progress");if(start.completionService!==null)resolve(start.completionService);}
  const elapsed=Math.min(seconds,a?a.endSecond-now.second:Infinity);if(elapsed<minimumSeconds)throw Error("clock_duration_boundary_exceeded");
  const ended=!!a&&now.second+elapsed===a.endSecond;
  const steps:GroupStep[]=[{type:DURATION_SETTLE,mode:"prepared",payload:{seconds,minimumSeconds,expectedSecond:now.second,expectedActivityId:a?.id??null,start:start===null?null:{...start}} as Json}];
  if(a?.completionService){const completion=resolve(a.completionService);if(ended){const cmd=completion.finish(structuredClone(a));if(!cmd||typeof cmd.type!=="string"||! /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(cmd.type)||cmd.type.split(".")[0]!==completion.namespace||!Object.hasOwn(cmd,"payload"))throw Error("activity_completion_invalid");steps.push({type:cmd.type,mode:"sync",payload:structuredClone(cmd.payload)});}}
  return {steps,elapsed,ended};
}
