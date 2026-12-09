import { DOMAIN_REGISTRY, domainRegistry, type Candidate, type Json, type PluginModule } from "../../sdk/index.ts";
import { OPENING_V1, type OpeningV1 } from "../../sdk/services/opening.ts";
import {
  STORY_ADVANCE, STORY_V1, parseStoryTime,
  type StoryFactRef, type StoryFactsServiceName, type StoryFactsV1, type StoryProgress, type StoryV1,
} from "../../sdk/services/story.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { compileStory, invalid, record, validFactsService } from "./catalog.ts";
import { STORY_FLAGS_V1, type StoryConditionV1, type StoryFlagsV1, type StoryRules } from "../../sdk/services/story-rules.ts";
import { conditionCompiler, firstMatching, type ConditionContext } from "./conditions.ts";

const batchSize = 32;
type State = { batch: number; progress: Record<string, StoryProgress> };
type Change = { progress: StoryProgress; point: number; order: number };
const stamp = (point: number) => new Date(point).toISOString().slice(0, 19);

export function storyPlugin(factServices: readonly StoryFactsServiceName[] = [], rules?: StoryRules): PluginModule {
  const bindings = [...factServices];
  const conditionNames = [...(rules?.conditionServices ?? [])];
  if (bindings.length > 32 || new Set(bindings).size !== bindings.length || bindings.some(name => !validFactsService(name))) invalid();
  if (conditionNames.length > 32 || new Set(conditionNames).size !== conditionNames.length ||
      conditionNames.some(name => !/^world\.story-condition\.[a-z][a-z0-9-]*\.v1$/.test(name))) invalid();
  return {
    id: "story", version: rules ? "1.1.0" : "1.0.0",
    inject: [DOMAIN_REGISTRY, OPENING_V1, WORLD_CLOCK_V1, ...bindings, ...(rules?.flags ? [STORY_FLAGS_V1] : []), ...conditionNames], provides: [STORY_V1],
    apply(ctx, config) {
      const opening = ctx.get(OPENING_V1) as OpeningV1;
      const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
      const facts = new Map(bindings.map(name => {
        const provider = ctx.get(name) as StoryFactsV1;
        if (typeof provider?.occurredAt !== "function") invalid();
        return [name, provider] as const;
      }));
      const settings = record(config);
      if (JSON.stringify(settings.factServices) !== JSON.stringify(bindings)) invalid();
      const flags = rules?.flags ? ctx.get(STORY_FLAGS_V1) as StoryFlagsV1 : undefined;
      const current = new Map(conditionNames.map(name => {
        const service = ctx.get(name) as StoryConditionV1;
        if (typeof service?.matches !== "function") invalid();
        return [name, service] as const;
      }));
      const declared = rules && record(settings.rules) as StoryRules | undefined;
      if (declared && (Boolean(declared.flags) !== Boolean(rules?.flags) ||
          JSON.stringify(declared.conditionServices ?? []) !== JSON.stringify(conditionNames))) invalid();
      const form = opening.form();
      const catalog = compileStory(settings.nodes, form, bindings, declared && conditionCompiler(declared, form, bindings, flags, current));
      let resolved: { origin: number; ordered: typeof catalog.ordered; byStart: typeof catalog.byStart } | undefined;
      function nodesAt(origin: number) {
        if (!rules) return catalog;
        if (resolved?.origin === origin) return resolved;
        const ordered = catalog.ordered.map(node => {
          const start = node.window!.start(origin), end = node.window!.end?.(origin) ?? Infinity;
          if (end <= start) invalid();
          return { ...node, start, end };
        });
        return resolved = { origin, ordered, byStart: [...ordered].sort((a, b) => a.start - b.start || a.order - b.order) };
      }

      function plan(state: State): Change[] {
        const start = opening.current();
        if (!start) return [];
        const view = clock.view();
        const origin = parseStoryTime(`${start.date}T${start.time}`);
        const now = parseStoryTime(`${view.date}T${view.time}`);
        if (now < origin) throw Error("story_clock_regressed");
        const cache = new Map<string, number | null>();
        const overlay = new Map<string, StoryProgress>();
        const changes: Change[] = [];
        const status = (id: string) => overlay.get(id) ?? (Object.hasOwn(state.progress, id) ? state.progress[id] : undefined);
        function readFact(ref: StoryFactRef): number | null {
          const key = `${ref.service}:${ref.id}`;
          if (!cache.has(key)) {
            const value = facts.get(ref.service)!.occurredAt(ref.id);
            const time = value === null ? null : parseStoryTime(value);
            if (time !== null && time > now) throw Error("story_fact_in_future");
            cache.set(key, time);
          }
          return cache.get(key)!;
        }
        const flagCache = new Map<string, ReturnType<StoryFlagsV1["changes"]>>();
        const currentCache = new Map<string, boolean>();
        const context: ConditionContext = {
          now, origin, opening: start, status, fact: readFact,
          flag(id) {
            if (!flagCache.has(id)) flagCache.set(id, flags!.changes(id));
            return flagCache.get(id)!;
          },
          current(service, id) {
            const key = `${service}:${id}`;
            if (!currentCache.has(key)) currentCache.set(key, current.get(service)!.matches(id));
            return currentCache.get(key)!;
          },
        };
        function add(id: string, phase: StoryProgress["phase"], point: number, order: number, triggeredAt?: string) {
          const progress = { id, phase, at: stamp(point), ...(triggeredAt === undefined ? {} : { triggeredAt }) };
          overlay.set(id, progress);
          changes.push({ progress, point, order });
        }
        const active = nodesAt(origin);
        let low = 0, high = active.byStart.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (active.byStart[middle].start <= now) low = middle + 1;
          else high = middle;
        }
        const due = low === active.byStart.length ? active.ordered
          : active.byStart.slice(0, low).sort((a, b) => a.order - b.order);
        for (const node of due) {
          let previous = status(node.id);
          if (!previous) {
            const history = node.history ? readFact(node.history) : null;
            if (history !== null && history <= origin && history >= node.start && history < node.end) {
              add(node.id, "historical", history, node.order);
              continue;
            }
            const answersMatch = Object.entries(node.openingAnswers ?? {}).every(([key, value]) =>
              Object.hasOwn(start.answers, key) && start.answers[key] === value);
            if (answersMatch) {
              const dependencies = (node.after ?? []).map(id => {
                const parent = status(id);
                return parent && parent.phase !== "expired" ? parseStoryTime(parent.triggeredAt ?? parent.at) : null;
              });
              if (dependencies.every(point => point !== null)) {
                const requirements = (node.requires ?? []).map(readFact);
                if (requirements.every(point => point !== null)) {
                  const point = firstMatching(node.condition, context, Math.max(origin, node.start, ...dependencies, ...requirements), node.end);
                  if (point !== null) {
                    add(node.id, "triggered", point, node.order);
                    previous = status(node.id);
                  }
                }
              }
            }
            if (!previous && now >= node.end) add(node.id, "expired", Math.max(origin, node.end), node.order);
          }
          if (previous?.phase === "triggered" && node.completion) {
            const completed = readFact(node.completion);
            if (completed !== null && completed >= parseStoryTime(previous.at)) {
              add(node.id, "completed", completed, node.order, previous.at);
            }
          }
        }
        return changes.sort((a, b) => a.point - b.point || a.order - b.order);
      }

      const reducer = (raw: Json, payload: Json): Json => {
        const state = raw as unknown as State;
        const { batch, progress } = payload as unknown as { batch: number; progress: StoryProgress };
        return { batch, progress: { ...state.progress, [progress.id]: progress } } as unknown as Json;
      };
      const domain = domainRegistry(ctx).register({
        namespace: "story", initial: { batch: 0, progress: {} },
        commands: {
          [STORY_ADVANCE](raw, payload): Candidate[] {
            const state = raw as unknown as State;
            const batch = record(payload).batch;
            if (batch !== state.batch + 1) throw Error("story_batch_stale");
            return plan(state).slice(0, batchSize).map(({ progress }) => ({
              type: `story.${progress.phase}`, payload: { batch, progress } as unknown as Json,
            }));
          },
        },
        reducers: { "story.historical": reducer, "story.triggered": reducer, "story.completed": reducer, "story.expired": reducer },
      });
      ctx.effect(() => domain.dispose);
      ctx.provide(STORY_V1, {
        status(id) {
          if (!catalog.byId.has(id)) throw Error("story_node_unknown");
          const state = domain.read() as unknown as State;
          return Object.hasOwn(state.progress, id) ? state.progress[id] : null;
        },
        nextBatch() {
          const state = domain.read() as unknown as State;
          const changes = plan(state);
          return changes.length ? { number: state.batch + 1, count: Math.min(changes.length, batchSize), remaining: changes.length > batchSize } : null;
        },
      } satisfies StoryV1);
    },
  };
}
