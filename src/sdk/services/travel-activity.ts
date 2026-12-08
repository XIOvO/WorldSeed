import type {ActivityStart} from "./activity-clock.ts";
export const TRAVEL_ACTIVITY_V1="world.travel-activity.v1";
/** Travel domain supplies the duration and its completion binding. */
export interface TravelActivityV1 {start(id:string,destination:string):ActivityStart;}
