import type { Receipt } from "../sdk/index.ts";
import type { PreparedTicket } from "../sdk/services/prepared.ts";
import type { ActionCapability, TurnCommitPort, TurnRequest, TurnV1 } from "../sdk/services/turn.ts";

export interface TurnResult { receipts: Receipt[]; failure?: { actor: string; reason: string }; }

/** Each actor is an independent transaction. The caller retries using the same request ID and roster. */
export async function runTurn(port: TurnCommitPort, turn: TurnV1, input: TurnRequest, signal?: AbortSignal): Promise<TurnResult> {
  const { id, text } = input, actors = [...input.actors];
  if (typeof id !== "string" || !id.trim() || id.length > 160 || typeof text !== "string" || !text.trim() || text.length > 4000 || !actors.length || actors.length > 8 || new Set(actors).size !== actors.length || actors.some(a => typeof a !== "string" || !a.trim() || a.length > 160)) throw Error("turn_request_invalid");
  const receipts: Receipt[] = [];
  for (const [index, actor] of actors.entries()) {
    const tickets = new Map<ActionCapability, PreparedTicket>();
    try {
      // One ID per actor, shared by all alternatives. A committed alternative wins on retry.
      const commandId = `turn:${JSON.stringify([id, index])}`;
      let conflict = false, replay: Receipt | undefined;
      for (const capability of turn.capabilities()) {
        try {
          const result = port.prepare({ id: commandId, type: capability.commandType, payload: { actor, text, actors } }, signal);
          if (result.kind === "committed") { replay = result.receipt; break; }
          tickets.set(capability, result.ticket);
        } catch (error) {
          if (error instanceof Error && error.message === "command_id_conflict") { conflict = true; continue; }
          throw error;
        }
      }
      if (replay) { receipts.push(replay); continue; }
      if (conflict) throw Error("command_id_conflict");
      const observation = turn.observe(actor, text);
      if (observation.self.id !== actor) throw Error("observation_actor_mismatch");
      const available = [...tickets.keys()].filter(capability => capability.available({ actor, location: observation.scene.location, visibleCharacterIds: [...observation.scene.visibleCharacterIds] }));
      if (!available.length) throw Error("action_unavailable");
      const choice = await turn.decide(observation, available.map(c => c.descriptor), signal);
      const selected = available.find(c => c.descriptor.id === choice.capability);
      if (!selected) throw Error("action_unavailable");
      receipts.push(port.executePrepared(tickets.get(selected)!, choice.args));
    } catch (error) {
      return { receipts, failure: { actor, reason: error instanceof Error ? error.message : "turn_failed" } };
    } finally {
      for (const ticket of tickets.values()) { try { port.cancelPrepared(ticket); } catch { /* host may already be closed */ } }
    }
  }
  return { receipts };
}
