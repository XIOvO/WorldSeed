import type { StoryFactRef, StoryNode, StoryPhase } from "./story.ts";

export const STORY_FLAGS_V1 = "world.story-flags.v1";
export const STORY_FLAGS_INGEST = "flags.ingest";
export type FlagValue = boolean | number | string;
export type FlagDefinition = { id: string; initial?: FlagValue } & (
  { kind: "boolean" } | { kind: "number" } | { kind: "enum"; values: readonly string[] }
);
export interface FlagBinding { event: string; flag: string; value: FlagValue; where?: Record<string, FlagValue> }
export interface FlagChange { value: FlagValue; at: string; sourceEventId: number; revision: number }
export interface StoryFlagsV1 {
  cursor(): number;
  handles(type: string): boolean;
  definition(id: string): FlagDefinition | undefined;
  changes(id: string): readonly FlagChange[];
}

export type StoryTime = string | { anchor: string; offsetSeconds?: number };
export type StoryConditionServiceName = `world.story-condition.${string}.v1`;
/** A live observation owned by its domain. It has no retrospective truth value. */
export interface StoryConditionV1 { matches(id: string): boolean; }
export type StoryCondition =
  | { all: readonly StoryCondition[] } | { any: readonly StoryCondition[] } | { not: StoryCondition }
  | { time: StoryTime } | { fact: StoryFactRef }
  | { node: string; phase: StoryPhase }
  | { flag: string; equals: FlagValue }
  | { flag: string; atLeast: number }
  | { opening: string; equals: string }
  | { current: { service: StoryConditionServiceName; id: string } };
export type RuleStoryNode = Omit<StoryNode, "opens" | "closes"> & {
  opens: StoryTime; closes?: StoryTime; when?: StoryCondition;
};
export interface StoryRules {
  anchors?: Readonly<Record<string, string>>;
  conditionServices?: readonly StoryConditionServiceName[];
  flags?: boolean;
}
