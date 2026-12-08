/** Stable, read-only inter-plugin contract. Independent of navigation implementation. */
export const LOCATION_V1 = "world.location.v1";
export interface LocationV1 {
  current(): string;
  view(): { location: string; exits: string[] };
}
