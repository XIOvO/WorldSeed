export const COMMISSION_BOARD_V1 = "world.commission-board.v1";
export const COMMISSION_BRIEF_V1 = "world.commission-brief.v1";
export const COMMISSION_ACTIONS_V1 = "world.player-capability.commission.v1";
export const COMMISSION_FACTS_V1 = "world.story-facts.commission.v1";
export const COMMISSION_OPPORTUNITY_V1 = "world.opportunity.story-commission.v1";
export const COMMISSION_RESOLVE = "commission.resolve";

export interface CommissionBriefV1 {
  readonly id: string;
  readonly title: string;
  readonly board: string;
  readonly requester: string;
  readonly member: string;
  readonly profile: string;
  readonly motive: string;
  canMeet(): boolean;
}

export interface CommissionBoardV1 {
  known(): { id: string; title: string; request: string; receivedAt: string; stage: "seen" | "accepted" | "prepared" | "completed" } | null;
}
