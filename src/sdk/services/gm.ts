import type { Event, Json } from "../index.ts";

export const GM_V1 = "world.gm.v1";
export interface OpportunityTrigger {
  event: Event;
  from: number;
  to: number;
  now: number;
}
export interface Opportunity {
  id: string;
  opens: number;
  expires: number;
  priority: number;
  scope: "foreground" | "background";
  payload: Json;
}
export interface OpportunityProviderV1 {
  readonly eventTypes: readonly string[];
  readonly command: string;
  collect(trigger: OpportunityTrigger): readonly Opportunity[];
  decide(opportunity: Opportunity, signal: AbortSignal): Promise<{ kind: "complete"; candidate: Json } | { kind: "decline" }>;
}
export interface ScheduledOpportunity extends Opportunity { provider: string; source: number }
export interface GmV1 {
  readonly initialSecond: number;
  cursor(): number;
  pending(): ScheduledOpportunity | null;
  provider(name: string): OpportunityProviderV1;
  handles(type: string): boolean;
  select(trigger: OpportunityTrigger): ScheduledOpportunity | undefined;
}
