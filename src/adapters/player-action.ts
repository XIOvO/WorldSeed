import { randomUUID } from "node:crypto";
import type { Event } from "../sdk/index.ts";
import { LOCATION_V1, type LocationV1 } from "../sdk/services/location.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../sdk/services/dialogue.ts";
import {
  PLAYER_ACTION_INTERPRETER_V1,
  type ConfirmedPlayerAction,
  type PlayerAction,
  type PlayerActionContext,
  type PlayerActionInterpreterV1,
  type PlayerActionPreview,
  type PlayerInterpretation,
} from "../sdk/services/player-action.ts";

interface PlayerActionHost {
  latestSequence(): number;
  service<T>(name: string): T | undefined;
}
type SessionResult =
  | Exclude<PlayerInterpretation, { kind: "candidate" }>
  | { kind: "confirmation"; preview: PlayerActionPreview };
const EXPIRES_MS = 60_000;

/** Trusted app, one player input session per live host. No database or command execution here. */
export function createPlayerActionSession(host: PlayerActionHost) {
  type Pending = {
    preview: PlayerActionPreview;
    revision: number;
    expires: number;
  };
  let pending: Pending | undefined,
    generation = 0,
    active: AbortController | undefined,
    closed = false;
  const invalidate = () => {
    generation++;
    pending = undefined;
    active?.abort();
    active = undefined;
  };
  function snapshot(includeDialogue = false): {
    revision: number;
    context: PlayerActionContext;
  } {
    if (closed) throw Error("player_action_session_closed");
    const location = host.service<LocationV1>(LOCATION_V1),
      dialogue = host.service<DialogueV1>(DIALOGUE_V1);
    if (!location || !dialogue)
      throw Error("player_action_dependencies_missing");
    const view = location.view();
    return {
      revision: host.latestSequence(),
      context: {
        location: view.location,
        exits: [...view.exits],
        visibleCharacters: [...dialogue.available()],
        recentDialogue: includeDialogue
          ? dialogue
              .history()
              .slice(-4)
              .map((t) => ({
                character: t.character,
                player: t.player.slice(0, 400),
                reply: t.reply.slice(0, 400),
              }))
          : [],
      },
    };
  }
  function valid(action: PlayerAction, context: PlayerActionContext): boolean {
    if (action.kind === "wait")
      return (
        Number.isSafeInteger(action.seconds) &&
        action.seconds > 0 &&
        action.seconds <= 86400
      );
    if (action.kind !== "move" && action.kind !== "invite") return false;
    return (
      context.exits.includes(action.destination) &&
      (action.kind !== "invite" ||
        context.visibleCharacters.includes(action.companion))
    );
  }
  return {
    async interpret(
      input: string,
      signal?: AbortSignal,
    ): Promise<SessionResult> {
      invalidate();
      const seq = generation;
      if (typeof input !== "string" || !input.trim() || input.length > 4000)
        return { kind: "clarify", reason: "invalid_input" };
      const before = snapshot(true),
        interpreter = host.service<PlayerActionInterpreterV1>(
          PLAYER_ACTION_INTERPRETER_V1,
        );
      if (!interpreter)
        return { kind: "unavailable", reason: "interpreter_unavailable" };
      const controller = new AbortController();
      active = controller;
      const combined = AbortSignal.any([
        controller.signal,
        ...(signal ? [signal] : []),
      ]);
      try {
        const result = await interpreter.interpret(
          input,
          before.context,
          combined,
        );
        if (combined.aborted || seq !== generation || closed)
          return { kind: "unavailable", reason: "stale_input" };
        const after = snapshot();
        if (after.revision !== before.revision)
          return { kind: "unavailable", reason: "stale_world" };
        if (result.kind !== "candidate")
          return result.kind === "dialogue" && result.speech !== input
            ? { kind: "clarify", reason: "invalid_speech" }
            : result;
        if (
          !valid(result.action, after.context) ||
          (result.speech !== null && result.speech !== input)
        )
          return { kind: "clarify", reason: "invalid_candidate" };
        const preview = {
          id: randomUUID(),
          action: structuredClone(result.action),
          speech: result.speech,
          input,
        };
        pending = {
          preview,
          revision: after.revision,
          expires: performance.now() + EXPIRES_MS,
        };
        return { kind: "confirmation", preview: structuredClone(preview) };
      } catch {
        return {
          kind: "unavailable",
          reason: combined.aborted ? "stale_input" : "decision_failed",
        };
      } finally {
        if (active === controller) active = undefined;
      }
    },
    confirm(id: string): ConfirmedPlayerAction {
      const current = pending;
      if (!current || current.preview.id !== id)
        throw Error("player_confirmation_invalid");
      // Single use even if stale, expired or otherwise invalid.
      pending = undefined;
      const now = snapshot();
      if (performance.now() >= current.expires)
        throw Error("player_confirmation_expired");
      if (
        now.revision !== current.revision ||
        !valid(current.preview.action, now.context)
      )
        throw Error("player_confirmation_stale");
      const { action, speech, input } = current.preview;
      return {
        revision: now.revision,
        action: structuredClone(action),
        speech,
        input,
      };
    },
    cancel(id: string): { speech: string | null } {
      const current = pending;
      if (!current || current.preview.id !== id)
        throw Error("player_confirmation_invalid");
      pending = undefined;
      const now = snapshot();
      if (
        performance.now() >= current.expires ||
        now.revision !== current.revision
      )
        throw Error("player_confirmation_stale");
      // Preserve original spoken text as a candidate, not an already committed fact.
      return { speech: current.preview.speech };
    },
    explicit(
      action: Extract<PlayerAction, { kind: "move" | "wait" }>,
    ): ConfirmedPlayerAction {
      invalidate();
      const now = snapshot();
      if (
        (action.kind !== "move" && action.kind !== "wait") ||
        !valid(action, now.context)
      )
        throw Error("player_explicit_action_invalid");
      const normalized: PlayerAction =
        action.kind === "move"
          ? { kind: "move", destination: action.destination }
          : { kind: "wait", seconds: action.seconds };
      return {
        revision: now.revision,
        action: normalized,
        speech: null,
        input: "",
      };
    },
    close() {
      invalidate();
      closed = true;
    },
  };
}
