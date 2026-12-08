import type { Event,Json } from "../index.ts";

export const EVIDENCE_V2="world.evidence.v2";
export const EVIDENCE_EVENT_DELIVER="evidence.deliver-event";
export const EVENT_TIME_V1="world.event-time.v1";
export interface EventTime {second:number;date:string;time:string;day:number;}
/** Domain-owned metadata, not a summary or invented interpretation of the event. */
export type EventParticipant={kind:"player"}|{kind:"actor";actorId:string};
export interface EventMetadata {location:string|null;participants:readonly EventParticipant[];audience:readonly string[];}
export interface EventMetadataProjectorV1 {project(event:Readonly<Event>):EventMetadata;}
export interface EventMetadataBinding {eventType:string;service:string;}
export interface EventEvidenceRecord extends EventMetadata {id:string;sourceSequence:number;sourceCommandId:string;sourceType:string;payload:Json;time:EventTime|null;}
export interface EventEvidenceV2 {cursor():number;supports(eventType:string):boolean;read(actorId:string):readonly EventEvidenceRecord[];}
/** Replay timestamps from the committed clock log; not wall clock or delivery time. */
export interface EventTimeV1 {timeline(events:readonly Event[]):ReadonlyMap<number,EventTime>;}
