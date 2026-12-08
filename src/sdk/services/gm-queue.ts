import type { GmV1, OpportunityTrigger, ScheduledOpportunity } from "./gm.ts";

export const GM_QUEUE_V1 = "world.gm-queue.v1";
export interface QueuedOpportunity extends ScheduledOpportunity { attempts: number }
export interface GmQueueV1 extends Pick<GmV1, "initialSecond" | "cursor" | "handles" | "provider"> {
  candidates(trigger: OpportunityTrigger): readonly ScheduledOpportunity[];
  queued(): readonly QueuedOpportunity[];
}
