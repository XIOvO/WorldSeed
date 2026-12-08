export const NPC_NAVIGATION_V1 = "world.npc-navigation.v1";
export const WORLD_SCHEDULE_V1 = "world.schedule.v1";

export interface NpcTrip { id: string; actor: string; from: string; to: string; start: number; end: number }
export interface NpcNavigationV1 {
  position(actor: string): string | null;
  duration(from: string, to: string): number;
}
export type ScheduleMilestone =
  | { id: string; at: number; kind: "notice"; title: string }
  | { id: string; at: number; kind: "departure" | "arrival"; trip: NpcTrip };
export interface WorldScheduleV1 { nextDue(): ScheduleMilestone | null }
