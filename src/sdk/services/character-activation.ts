import type { Json } from "../index.ts";

export const OPENING_GRANTS_V1 = "world.opening-grants.v1";
export const ACTIVATION_MATERIALS_V1 = "world.character-activation-materials.v1";
export const CHARACTER_INITIALIZER_V1 = "world.character-initializer.v1";
export const CIF_ACTIVATION_V1 = "world.cif-activation.v1";
export const CIF_INITIALIZE = "cognition.initialize";

export interface OpeningGrant {
  id: string;
  fact: string;
  fields: readonly { field: string; value: string }[];
}
export interface OpeningGrantsV1 {
  read(actorId: string): readonly OpeningGrant[];
}

export interface ActivationMaterial {
  id: string;
  kind: "opening" | "fact" | "interpretation";
  text: string;
  occurredAt?: string;
}
export interface ActivationMaterialsV1 {
  read(actorId: string): { at: string; materials: readonly ActivationMaterial[] };
}
export interface CharacterInitializationBrief {
  actorId: string;
  at: string;
  baseline: readonly { id: string; kind: string; text: string }[];
  materials: readonly ActivationMaterial[];
}
export interface CharacterInitializerV1 {
  generate(brief: CharacterInitializationBrief, signal?: AbortSignal): Promise<Json>;
}
export interface CifActivationV1 {
  status(actorId: string): "pending" | "ready" | "unmanaged";
  brief(actorId: string): CharacterInitializationBrief;
}
