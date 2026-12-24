import type { PluginModule } from "../sdk/index.ts";
import { DECISION_V1, type DecisionV1 } from "../sdk/services/turn.ts";
import { parseHybrid, type Presentation } from "../plugins/decision-pi/public.ts";
import { applyWithDecision } from "./decision-observer.ts";

/** One authored reply; `when` is a RegExp source tested against the player's text. */
export interface OfflineStageLine {
  when?: string;
  reply: string;
}

/**
 * World-authored offline hybrid replies (no model).
 * `cast` entries match by exact actor id; everyone else uses `fallback`.
 * The last line without `when` in a list is the default.
 */
export interface OfflineStageScript {
  cast: readonly { actor: string; lines: readonly OfflineStageLine[] }[];
  fallback: readonly OfflineStageLine[];
}

export type StageCandidate = (actorId: string, parts: readonly Presentation[], emotionText: string | null) => void;
export type DecisionObserve = (entry: { actor: string; input: unknown; output?: unknown; error?: string; ms: number }) => void;

const SPEAK = "dialogue.speak.v1";

export function scriptedReply(script: OfflineStageScript, actorId: string, playerText: string): string {
  const lines = script.cast.find(c => c.actor === actorId)?.lines ?? script.fallback;
  const q = playerText.trim();
  const hit = lines.find(l => l.when !== undefined && new RegExp(l.when).test(q)) ?? lines.find(l => l.when === undefined);
  if (!hit) throw Error("offline_stage_script_incomplete");
  return hit.reply;
}

/**
 * Offline hybrid stage: authored speech for dialogue turns; every other capability
 * (phone, stickers, timeline …) is delegated unchanged to the wrapped rule adapter.
 */
export function offlineStagePlugin(
  script: OfflineStageScript,
  fallback: PluginModule,
  onCandidate: StageCandidate,
  observe?: DecisionObserve,
): PluginModule {
  return {
    id: "hybrid-stage-offline",
    version: "2.0.0",
    inject: fallback.inject,
    provides: [DECISION_V1],
    apply(ctx, config) {
      return applyWithDecision(fallback, ctx, config, (rule, provide) => {
        const staged: DecisionV1 = {
          async decide(observation, actions, signal) {
            if (!actions.some(a => a.id === SPEAK)) return rule.decide(observation, actions, signal);
            signal?.throwIfAborted();
            const started = performance.now();
            const xml = scriptedReply(script, observation.self.id, observation.playerText);
            const parsed = parseHybrid(xml, actions, true);
            const changes = (parsed.value as { changes?: { emotion?: { text?: string } | null } }).changes;
            const emotion = changes?.emotion && typeof changes.emotion.text === "string" ? changes.emotion.text : null;
            onCandidate(observation.self.id, parsed.parts, emotion);
            const { capability, args } = parsed.value as { capability: string; args: Record<string, string> };
            const output = { capability, args };
            try {
              observe?.({ actor: observation.self.id, input: { observation, actions }, output, ms: performance.now() - started });
            } catch { /* Diagnostics must not affect the decision. */ }
            return output;
          },
        };
        provide(staged);
      });
    },
  };
}
