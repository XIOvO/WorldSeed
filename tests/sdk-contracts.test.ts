import assert from "node:assert/strict";
import test from "node:test";
import { boot } from "../src/host/boot.ts";
import { contextBuilder } from "../src/plugins/context-builder/index.ts";
import type { Event, Json, PluginModule } from "../src/sdk/index.ts";
import type { AgentObservation } from "../src/sdk/services/agent.ts";
import {
  CONTEXT_V1, type ContextFragment, type ContextSourceV1, type ContextV1,
} from "../src/sdk/services/context.ts";
import { GM_QUEUE_V1, type GmQueueV1 } from "../src/sdk/services/gm-queue.ts";
import type { OpportunityProviderV1 } from "../src/sdk/services/gm.ts";
import { OPENING_CONFIRM, OPENING_V1, type OpeningV1 } from "../src/sdk/services/opening.ts";
import { STORY_ADVANCE, STORY_V1, type StoryFactsV1, type StoryV1 } from "../src/sdk/services/story.ts";
import { STORY_FLAGS_INGEST, STORY_FLAGS_V1, type StoryFlagsV1 } from "../src/sdk/services/story-rules.ts";
import {
  STORY_LIFECYCLE_INGEST, STORY_LIFECYCLE_TICK, STORY_LIFECYCLE_V1, STORY_OFFER_READY, STORY_OUTCOMES_V1,
  type StoryLifecycleV1,
} from "../src/sdk/services/story-lifecycle.ts";
import {
  UNIFIED_STORY_INGEST, UNIFIED_STORY_V1, UNIFIED_STORY_OFFER_READY, UNIFIED_STORY_TICK,
  type UnifiedStoryV1,
} from "../src/sdk/services/unified-story.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";

/** Published shapes used by existing providers and consumers. Keep the baseline independent of the live SDK types. */
type Clock = {
  view: () => {
    second: number; day: number; date: string; time: string; weekday: number;
    activity: { id: string; label: string; endSecond: number } | null;
  };
};
type OpeningAnswers = Record<string, string>;
type OpeningField = { id: string; label: string; visibleWhen?: OpeningAnswers } & (
  { kind: "text"; maxLength: number } | { kind: "choice"; options: readonly { id: string; label: string }[] }
);
type OpeningPreview = { answers: OpeningAnswers; location: string };
type Opening = {
  form: () => { title: string; fields: readonly OpeningField[] };
  preview: (answers: unknown) => OpeningPreview;
  current: () => (OpeningPreview & { date: string; time: string }) | null;
};
type Story = {
  status: (id: string) => {
    id: string; phase: "historical" | "triggered" | "completed" | "expired"; at: string; triggeredAt?: string;
  } | null;
  nextBatch: () => { number: number; count: number; remaining: boolean } | null;
};
type StoryFacts = { occurredAt: (id: string) => string | null };
type FlagValue = boolean | number | string;
type FlagDefinition = { id: string; initial?: FlagValue } & (
  { kind: "boolean" } | { kind: "number" } | { kind: "enum"; values: readonly string[] }
);
type Flags = {
  cursor: () => number;
  handles: (type: string) => boolean;
  definition: (id: string) => FlagDefinition | undefined;
  changes: (id: string) => readonly { value: FlagValue; at: string; sourceEventId: number; revision: number }[];
};
type Lifecycle = {
  status: (id: string) => {
    phase: "pending" | "deferred" | "active" | "invalidated" | "resolved" | "expired" | "historical";
    attempt: number; eligible?: boolean; offered?: boolean; retryAt?: string;
    outcome?: { key: string; summary: string; evidenceIds: readonly number[]; resolvedAt: string };
  };
  cursor: () => number;
  handles: (type: string) => boolean;
  due: () => string | null;
};
type Trigger = { event: Event; from: number; to: number; now: number };
type Opportunity = {
  id: string; opens: number; expires: number; priority: number;
  scope: "foreground" | "background"; payload: Json;
};
type OpportunityProvider = {
  readonly eventTypes: readonly string[];
  readonly command: string;
  collect: (trigger: Trigger) => readonly Opportunity[];
  decide: (opportunity: Opportunity, signal: AbortSignal) => Promise<{ kind: "complete"; candidate: Json } | { kind: "decline" }>;
};
type ScheduledOpportunity = Opportunity & { provider: string; source: number };
type GmQueue = {
  readonly initialSecond: number;
  cursor: () => number;
  handles: (type: string) => boolean;
  provider: (name: string) => OpportunityProvider;
  candidates: (trigger: Trigger) => readonly ScheduledOpportunity[];
  queued: () => readonly (ScheduledOpportunity & { attempts: number })[];
};
type Observation = {
  self: { id: string; profile: string };
  scene: { location: string; visibleCharacterIds: readonly string[] };
  playerText: string;
  recentPublicDialogue: readonly { character: string; player: string; reply: string }[];
  provisionalDialogue?: readonly { speaker: string; text: string }[];
};
type Context = {
  build: (
    observation: Observation,
    actions: readonly { id: string; description: string; fields: readonly { name: string; description: string; maxLength: number }[] }[],
  ) => { publicPrefix: string; stablePrefix: string; prompt: string; omitted: number };
};
type Fragment = {
  id: string;
  revision: string;
  audience: { kind: "public" } | { kind: "actor"; actorId: string };
  stability: "stable" | "long-term" | "dynamic";
  priority: number;
  required: boolean;
  text: string;
};
type Query = { scope: "public" } | {
  scope: "actor"; actorId: string; location: string; visibleCharacterIds: readonly string[]; playerText: string;
};
type ContextSource = { read: (query: Readonly<Query>) => readonly Fragment[] };

// Convert methods to function properties so strictFunctionTypes checks narrowed input parameters.
type FunctionProperties<T> = {
  [Key in keyof T]: T[Key] extends (...args: infer Args) => infer Result ? (...args: Args) => Result : T[Key];
};
type Compatible<Live, Baseline> = FunctionProperties<Live> extends Baseline
  ? Baseline extends FunctionProperties<Live> ? true : false
  : false;
type Expect<Condition extends true> = Condition;
type ContainsKeys<Live, Baseline> = Exclude<keyof Baseline, keyof Live> extends never ? true : false;

type ClockV1Compatibility = Expect<Compatible<WorldClockV1, Clock>>;
type OpeningV1Compatibility = Expect<Compatible<OpeningV1, Opening>>;
type StoryV1Compatibility = Expect<Compatible<StoryV1, Story>>;
type StoryFactsV1Compatibility = Expect<Compatible<StoryFactsV1, StoryFacts>>;
type FlagsV1Compatibility = Expect<Compatible<StoryFlagsV1, Flags>>;
type LifecycleV1Compatibility = Expect<Compatible<StoryLifecycleV1, Lifecycle>>;
type UnifiedNodeState = {
  phase: ReturnType<Lifecycle["status"]>["phase"];
  triggeredAt?: string;
  historicalAt?: string;
  startedAt?: string;
  endedAt?: string;
  progress?: { attempt: number; offered?: boolean; retryAt?: string };
  outcome?: ReturnType<Lifecycle["status"]>["outcome"];
};
type UnifiedStoryV1Compatibility = Expect<Compatible<UnifiedStoryV1, { status: (id: string) => UnifiedNodeState }>>;
type GmQueueV1Compatibility = Expect<Compatible<GmQueueV1, GmQueue>>;
type OpportunityProviderV1Compatibility = Expect<Compatible<OpportunityProviderV1, OpportunityProvider>>;
type ContextV1Compatibility = Expect<Compatible<ContextV1, Context>>;
type ContextSourceV1Compatibility = Expect<Compatible<ContextSourceV1, ContextSource>>;
type ContextFragmentV1Compatibility = Expect<Compatible<ContextFragment, Fragment>>;
// Structural compatibility alone allows an optional field to disappear, even if existing callers read it.
type OpeningFieldKeys = Expect<ContainsKeys<ReturnType<OpeningV1["form"]>["fields"][number], OpeningField>>;
type StoryProgressKeys = Expect<ContainsKeys<NonNullable<ReturnType<StoryV1["status"]>>, NonNullable<ReturnType<Story["status"]>>>>;
type FlagDefinitionKeys = Expect<ContainsKeys<NonNullable<ReturnType<StoryFlagsV1["definition"]>>, FlagDefinition>>;
type LifecycleStateKeys = Expect<ContainsKeys<ReturnType<StoryLifecycleV1["status"]>, ReturnType<Lifecycle["status"]>>>;
type UnifiedStoryStateKeys = Expect<ContainsKeys<ReturnType<UnifiedStoryV1["status"]>, UnifiedNodeState>>;
type ObservationKeys = Expect<ContainsKeys<AgentObservation, Observation>>;

test("stable SDK names remain visible across assembly and history consumers", () => {
  assert.deepEqual({
    WORLD_CLOCK_V1, OPENING_V1, OPENING_CONFIRM, STORY_V1, STORY_ADVANCE, STORY_FLAGS_V1, STORY_FLAGS_INGEST,
    STORY_LIFECYCLE_V1, STORY_LIFECYCLE_INGEST, STORY_LIFECYCLE_TICK, STORY_OFFER_READY, STORY_OUTCOMES_V1,
    UNIFIED_STORY_V1, UNIFIED_STORY_INGEST, UNIFIED_STORY_TICK,
    UNIFIED_STORY_OFFER_READY, GM_QUEUE_V1, CONTEXT_V1,
  }, {
    WORLD_CLOCK_V1: "world.clock.v1",
    OPENING_V1: "world.opening.v1",
    OPENING_CONFIRM: "opening.confirm",
    STORY_V1: "world.story.v1",
    STORY_ADVANCE: "story.advance",
    STORY_FLAGS_V1: "world.story-flags.v1",
    STORY_FLAGS_INGEST: "flags.ingest",
    STORY_LIFECYCLE_V1: "world.story-lifecycle.v1",
    STORY_LIFECYCLE_INGEST: "story-life.ingest",
    STORY_LIFECYCLE_TICK: "story-life.tick",
    STORY_OFFER_READY: "story-life.offer-ready",
    STORY_OUTCOMES_V1: "world.story-facts.outcomes.v1",
    UNIFIED_STORY_V1: "world.unified-story.v1",
    UNIFIED_STORY_INGEST: "story.ingest-lifecycle",
    UNIFIED_STORY_TICK: "story.tick-lifecycle",
    UNIFIED_STORY_OFFER_READY: "story.offer-ready",
    GM_QUEUE_V1: "world.gm-queue.v1",
    CONTEXT_V1: "world.context.v1",
  });
});

const notes = "world.context-source.baseline-notes.v1";
const sources = [{ service: notes, scope: "actor" as const }];
const builder = { module: contextBuilder(sources), config: { sources } };

function notesProvider(id: string, version: string, read: ContextSource["read"], service = notes): PluginModule {
  return { id, version, inject: [], provides: [service], apply(ctx) { ctx.provide(service, { read }); } };
}
const privateNote = (actorId: string, text: string): Fragment => ({
  id: "private-note", revision: "1", audience: { kind: "actor", actorId },
  stability: "stable", priority: 80, required: true, text,
});

test("unchanged context builder accepts baseline providers from independent packages with the same service major", async () => {
  const first = notesProvider("handwritten-notes", "1.0.0", () => [privateNote("同桌", "原始资料")]);
  const second = notesProvider("indexed-notes", "2.3.0", query =>
    query.scope === "actor" && query.location === "教室" ? [
      privateNote(query.actorId, "替换后的资料"),
      privateNote("班长", "班长的私有资料"),
    ] : []);
  const observation: Observation = {
    self: { id: "同桌", profile: "" }, scene: { location: "教室", visibleCharacterIds: ["同桌", "班长"] },
    playerText: "你好", recentPublicDialogue: [],
  };
  for (const [module, text] of [[first, "原始资料"], [second, "替换后的资料"]] as const) {
    const host = await boot({ id: "sdk-context-baseline", plugins: [{ module, config: null }, builder] });
    try {
      const context = host.service<Context>("world.context.v1")!.build(observation, []);
      assert.ok(context.stablePrefix.includes(text));
      assert.ok(context.prompt.includes("你好"));
      assert.ok(!context.prompt.includes("班长的私有资料"));
      assert.deepEqual(host.history(), []);
    } finally { await host.close(); }
  }
  const wrongMajor = notesProvider("incompatible-notes", "1.0.0", () => [], "world.context-source.baseline-notes.v2");
  await assert.rejects(boot({ id: "sdk-context-incompatible", plugins: [{ module: wrongMajor, config: null }, builder] }),
    /plugin_dependency_missing/);
});
