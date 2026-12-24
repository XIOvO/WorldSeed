export const BOND_V1 = "world.bond.v1";
export const BOND_CONTEXT_SOURCE = "world.context-source.bond.v1";

export type BondStage = "stranger" | "acquaintance" | "friendly" | "close" | "crush" | "lover";

export interface ActorBond {
  actor: string;
  score: number;
  stage: BondStage;
  stageLabel: string;
  addressAs: string;
  impression: string;
  boundary: string;
  interactions: number;
  lastDate: string | null;
}

export interface BondV1 {
  list(): ActorBond[];
  get(actor: string): ActorBond | null;
  forPrompt(actor: string): string;
}
