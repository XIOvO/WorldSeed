export const TRAVEL_V1 = "world.travel.v1";
export interface TravelRoute { id:string; from:string; to:string; companion:string|null; endSecond:number; }
/** Navigation owns participant locations and pending route; the clock owns current seconds. */
export interface TravelV1 {
  route():TravelRoute|null;
  visible():string[];
  duration(destination:string):number;
}
