import type {Json} from "../index.ts";
import type {ActivityBoundary,ClockView} from "./world-clock.ts";

export const ACTIVITY_CLOCK_V1="world.activity-clock.v1";
export const DURATION_SETTLE="clock.settle-duration";
/** Null completion service means the clock can end the activity independently. */
export interface ControlledActivity extends ActivityBoundary {completionService:string|null;}
export interface ActivityStart {id:string;label:string;seconds:number;completionService:string|null;}
export interface DurationRequest {seconds:number;minimumSeconds:number;expectedSecond:number;expectedActivityId:string|null;start:ActivityStart|null;}
export interface ActivityClockV1 {view():Omit<ClockView,"activity">&{activity:ControlledActivity|null};}
/** A domain proposes its own synchronous completion command; no commit or time write capability. */
export interface ActivityCompletionV1 {readonly namespace:string;finish(activity:Readonly<ControlledActivity>):{type:string;payload:Json};}
export const validCompletionService=(v:unknown):v is string=>typeof v==="string"&&v.length<=160&&/^world\.activity-completion\.[a-z0-9-]+\.v1$/.test(v);
