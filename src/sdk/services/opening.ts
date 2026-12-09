export const OPENING_V1 = "world.opening.v1";
export const OPENING_NAVIGATION_V1 = "world.opening-navigation.v1";
export const OPENING_CONTEXT_V1 = "world.context-source.opening.v1";
export const OPENING_CONFIRM = "opening.confirm";
export const OPENING_PLACE = "move.opening-place";

export type OpeningAnswers = Record<string, string>;
type Field = { id: string; label: string; visibleWhen?: OpeningAnswers };
export type OpeningField = Field & (
  | { kind: "text"; maxLength: number }
  | { kind: "choice"; options: readonly { id: string; label: string }[] }
);
export interface OpeningForm { title: string; fields: readonly OpeningField[] }
export interface OpeningPreview { answers: OpeningAnswers; location: string }
export type OpeningRecord = OpeningPreview & { date: string; time: string };

export interface OpeningV1 {
  form(): OpeningForm;
  preview(answers: unknown): OpeningPreview;
  current(): OpeningRecord | null;
}

export interface OpeningNavigationV1 {
  hasLocation(id: string): boolean;
  placedAt(): string | null;
}
