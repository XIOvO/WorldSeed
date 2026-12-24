import type { IncomingMessage, ServerResponse } from "node:http";
import { journalFailure } from "../../adapters/debug-journal.ts";
import { inspectWorld } from "../../adapters/debug-panel.ts";
import type { ActorCue } from "../../adapters/web-projection.ts";
import {
  confirmPlayerAction,
  continuePlayerScene,
  executeSpeakTurn,
  interpretPlayerAction,
  observeGesture,
  replyTargets,
  travelRoute,
} from "../gameplay-service.ts";
import { isLocalJsonRequest, isLocalOrigin, readJsonBody, reply, sendSse, stringList, trimmed } from "../http.ts";
import { publicAction } from "../narrative.ts";
import type { WebRuntime } from "../runtime.ts";
import { advanceScene } from "../story.ts";

export { replyTargets, travelRoute };

const VALID_ITEM_ACTIONS = new Set(["take", "drop", "pack", "give", "gift", "return", "consume", "borrow"]);

export async function handleGameplay(
  rt: WebRuntime,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;

  // Enforce local origin on all state-changing gameplay routes.
  if (req.method === "POST" && !isLocalOrigin(req)) {
    return reply(res, 403, { error: "invalid_origin" });
  }

  if (req.method === "GET" && pathname === "/api/runtime-info") {
    return reply(res, 200, {
      sceneReferences: rt.sceneReferences.enabled,
      worldId: rt.profile.id,
      decisions: rt.decisions.status(),
      mode: rt.runtimeMode,
      protocol: rt.runtimeProtocol,
      characterModel: rt.characterModelMeta,
      capabilities: {
        sseSpeak: true,
        cancelTurn: true,
        catchUp: true,
        actionInterpret: true,
        hybridPresentation: rt.runtimeProtocol === "hybrid",
        debugPanel: Boolean(rt.options.debug),
        phone: true,
        social: !rt.options.legacyPhone,
      },
    });
  }

  if (rt.options.debug && req.method === "GET" && pathname === "/api/debug") {
    if (!isLocalOrigin(req)) return reply(res, 403, { error: "invalid_origin" });
    const sample = url.searchParams.get("source") === "demo";
    if (sample && !rt.demo) return reply(res, 404, { error: "demo_not_enabled" });
    const actor = url.searchParams.get("actor") ?? undefined;
    const snapshot = sample
      ? await rt.demo!(actor)
      : await rt.saves.use((game) =>
          inspectWorld(
            game.host,
            game.trace!,
            rt.knownActors,
            rt.saves.current()?.number ?? null,
            actor,
            Boolean(game.opening && !game.opening.current()),
          ),
        );
    return reply(res, 200, { snapshot, demoAvailable: Boolean(rt.demo), journalAvailable: Boolean(rt.journal) });
  }

  if (req.method === "GET" && pathname === "/api/capabilities") {
    return reply(res, 200, { capabilities: await rt.saves.use((game) => game.list()) });
  }

  if (req.method === "GET" && pathname === "/api/state") {
    const state = await rt.saves.use((game) => rt.projectState(game));
    rt.recordProjectionMeta(state);
    return reply(res, 200, state);
  }

  if (req.method === "POST" && pathname === "/api/scene-references") {
    if (!isLocalJsonRequest(req, true)) return reply(res, 403, { error: "invalid_origin" });
    const body = await readJsonBody(req);
    rt.sceneReferences.enabled = body.enabled === true;
    return reply(res, 200, { enabled: rt.sceneReferences.enabled });
  }

  if (req.method === "POST" && pathname === "/api/action/interpret") {
    const body = await readJsonBody(req);
    const input = trimmed(body.input);
    if (!input) return reply(res, 400, { error: "empty_input" });
    if (input.length > 4000) return reply(res, 400, { error: "input_too_long" });
    const result = await interpretPlayerAction(rt, input, {
      narrative: body.narrative === true,
      automatic: body.automatic === true,
    });
    return reply(res, 200, result);
  }

  if (req.method === "POST" && pathname === "/api/action/confirm") {
    const body = await readJsonBody(req);
    const id = trimmed(body.id);
    if (!id) return reply(res, 400, { error: "missing_confirmation_id" });
    const payload = await confirmPlayerAction(rt, id, stringList(body.recipients));
    return reply(res, 200, payload);
  }

  if (req.method === "POST" && pathname === "/api/scene/respond") {
    if (!isLocalJsonRequest(req, true)) return reply(res, 403, { error: "invalid_origin" });
    const { token, answer } = await readJsonBody(req);
    if (answer !== "accept" && answer !== "decline") return reply(res, 400, { error: "invalid_response" });
    const next = await rt.saves.use(async (game) => {
      const step = rt.projectState(game).story?.step;
      if (!step?.choice || step.choice.token !== token) return null;
      const result = await game.storyEvent("wsp.respond", { id: "meeting:" + step.event, answer });
      rt.recordMaintenance(result.maintenance);
      return rt.projectState(game);
    });
    if (!next) return reply(res, 409, { error: "scene_changed" });
    rt.recordProjectionMeta(next);
    return reply(res, 200, next);
  }

  if (req.method === "POST" && pathname === "/api/scene/continue") {
    if (!isLocalJsonRequest(req, true)) return reply(res, 403, { error: "invalid_origin" });
    const cursor = trimmed((await readJsonBody(req)).cursor);
    const cancel = new AbortController();
    res.once("close", () => {
      if (!res.writableEnded) cancel.abort();
    });
    try {
      const state = await continuePlayerScene(rt, cursor, cancel.signal);
      return reply(res, 200, state);
    } catch (err) {
      if (cancel.signal.aborted) return true;
      throw err;
    }
  }

  if (req.method === "POST" && pathname === "/api/action/cancel") {
    const id = trimmed((await readJsonBody(req)).id);
    if (!id) return reply(res, 400, { error: "missing_confirmation_id" });
    return reply(res, 200, await rt.saves.use((game) => game.cancel(id)));
  }

  if (req.method === "POST" && pathname === "/api/catch-up") {
    const state = await rt.saves.use(async (game) => {
      rt.recordMaintenance(await game.catchUp());
      await advanceScene(rt, game);
      return rt.projectState(game);
    });
    rt.recordProjectionMeta(state);
    return reply(res, 200, state);
  }

  if (req.method === "POST" && pathname === "/api/speak/stream") {
    const body = await readJsonBody(req);
    const text = trimmed(body.text);
    if (!text) return reply(res, 400, { error: "empty_text" });
    const recipients = stringList(body.recipients);

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });

    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) ac.abort();
    });

    try {
      const state = await executeSpeakTurn(rt, {
        text,
        recipients,
        action: body.action,
        signal: ac.signal,
        observerFactory: (total) => {
          let step = 0;
          return {
            onStart: (actorId) => {
              step += 1;
              sendSse(res, "thinking", { actor: actorId, step, total });
            },
            onEnd: (actorId) => sendSse(res, "actor_replied", { actor: actorId, step, total }),
          };
        },
        onPartial: (partialState) => sendSse(res, "partial", { state: partialState }),
      });
      sendSse(res, "done", { state });
    } catch (err) {
      const aborted = ac.signal.aborted;
      const code = aborted ? "turn_cancelled" : err instanceof Error ? err.message : "internal_error";
      journalFailure(code);
      sendSse(res, "error", { error: code, aborted });
    } finally {
      if (!res.writableEnded) res.end();
    }
    return true;
  }

  if (req.method === "POST" && pathname === "/api/speak") {
    const body = await readJsonBody(req);
    const text = trimmed(body.text);
    if (!text) return reply(res, 400, { error: "empty_text" });
    const state = await executeSpeakTurn(rt, {
      text,
      recipients: stringList(body.recipients),
      action: body.action,
    });
    return reply(res, 200, state);
  }

  if (req.method === "POST" && pathname === "/api/story/choose") {
    if (!isLocalJsonRequest(req, true)) return reply(res, 403, { error: "invalid_origin" });
    const body = await readJsonBody(req);
    if (!rt.options.debug) return reply(res, 403, { error: "debug_only" });
    const choice = trimmed(body.choice);
    const state = await rt.saves.use(async (game) => {
      if (
        !rt.saves.current() ||
        body.save !== rt.saves.current()?.number ||
        !rt.projectState(game).story?.choices.some((c) => c.value === choice)
      ) {
        return null;
      }
      const [id, resultId] = choice.split(":");
      const result = await game.storyEvent("wsp.choose", { id, result: resultId });
      rt.recordMaintenance(result.maintenance);
      return rt.projectState(game);
    });
    if (!state) return reply(res, 409, { error: "剧情选项已变化，请刷新后重试。" });
    rt.recordProjectionMeta(state);
    return reply(res, 200, state);
  }

  if (req.method === "POST" && pathname === "/api/inventory/action") {
    if (!isLocalJsonRequest(req, true)) return reply(res, 403, { error: "invalid_origin" });
    const body = await readJsonBody(req);
    const action = trimmed(body.action);
    const id = trimmed(body.id);
    const target = trimmed(body.target);
    if (!id || !VALID_ITEM_ACTIONS.has(action)) {
      return reply(res, 400, { error: "invalid_item_action" });
    }
    const state = await rt.saves.use(async (game) => {
      if (body.save !== rt.saves.current()?.number) throw Error("当前存档已变化，请重新打开物品清单。");
      const before = rt.projectState(game).inventory;
      if (!before || ![...before.carried, ...before.nearby, ...before.lent, ...before.offers].some((i) => i.id === id)) {
        throw Error("物品已不在此处，请刷新清单。");
      }
      const result = await game.itemAction(action, id, target || undefined);
      rt.recordMaintenance(result.maintenance);
      return rt.projectState(game);
    });
    rt.recordProjectionMeta(state);
    return reply(res, 200, state);
  }

  if (req.method === "POST" && pathname === "/api/move") {
    const movement = await readJsonBody(req);
    const destination = trimmed(movement.destination);
    if (!destination) return reply(res, 400, { error: "missing_destination" });
    const state = await rt.saves.use((game) => travelRoute(rt, game, destination, movement));
    rt.recordProjectionMeta(state);
    return reply(res, 200, state);
  }

  if (req.method === "POST" && pathname === "/api/wait") {
    const waitBody = await readJsonBody(req);
    const seconds = Number(waitBody.seconds);
    if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 172800) {
      return reply(res, 400, { error: "invalid_seconds" });
    }
    const state = await rt.saves.use(async (game) => {
      const action = waitBody.narration === true ? publicAction(trimmed(waitBody.action), "") : "";
      const prior = rt.projectState(game);
      await observeGesture(rt, game, action, prior.actors);
      const waited = await game.explicit({ id: "time.wait", args: { seconds: String(seconds) } });
      rt.recordMaintenance(waited.maintenance);
      const after = rt.projectState(game);
      const sameAudience = prior.location === after.location && after.actors.every((a) => prior.actors.includes(a));
      await advanceScene(
        rt,
        game,
        undefined,
        undefined,
        waitBody.narration === true && sameAudience ? action || "玩家保持沉默" : undefined,
      );
      return rt.projectState(game);
    });
    rt.recordProjectionMeta(state);
    return reply(res, 200, state);
  }

  if (req.method === "POST" && pathname === "/api/cue") {
    const body = await readJsonBody(req);
    const actorId = trimmed(body.actorId);
    if (!actorId) return reply(res, 400, { error: "missing_actor_id" });
    const prev = rt.cueOverrides.get(actorId) ?? { actorId };
    const next: ActorCue = {
      actorId,
      outfit: typeof body.outfit === "string" ? body.outfit : prev.outfit,
      pose: typeof body.pose === "string" ? body.pose : prev.pose,
      emotion: typeof body.emotion === "string" ? body.emotion : prev.emotion,
      exprId: typeof body.exprId === "string" ? body.exprId : body.emotion ? undefined : prev.exprId,
    };
    rt.cueOverrides.set(actorId, next);
    return reply(res, 200, await rt.saves.use((game) => rt.projectState(game)));
  }

  return false;
}
