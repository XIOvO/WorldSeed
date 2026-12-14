export const PLACES_V1 = "world.places.v1";
export const PASSAGES_V1 = "world.passages.v1";
export const PLACE_CONTEXT_V1 = "world.context-source.place.v1";

export type Access = {
  date: string;
  time: string;
  status: "open" | "closed-day" | "outside-hours";
  hours: string | null;
};
export type PlaceView = Access & {
  id: string;
  zone: string;
  description: string;
};

/** Public authored data. No occupants, actor permissions or private state. */
export interface PlacesV1 {
  /** Static, usable before clock state is loaded. Unknown places must reject. */
  exitOf(id: string): string | null;
  at(id: string, afterSeconds?: number): PlaceView;
}

/** A public, one-step forecast. Only the navigation owner can authorise the move. */
export type Passage = {
  destination: string;
  seconds: number;
  arrival: Access;
  allowed: boolean;
};
export interface PassagesV1 {
  current(): PlaceView | null;
  paths(): Passage[];
}
