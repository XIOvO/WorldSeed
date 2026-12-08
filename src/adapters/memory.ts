import type { WorldProfile } from "../sdk/index.ts";
import { MEMORY_COMMIT, MEMORY_GENERATOR_V1, MEMORY_V1, parseMemoryProposal, type MemoryGeneratorV1, type MemoryV1 } from "../sdk/services/memory.ts";
import { ModelError } from "../sdk/services/model-error.ts";
import type { TurnRequest, TurnV1 } from "../sdk/services/turn.ts";
import { openEvidenceWorld, runEvidenceTurn, type EvidenceHost } from "./evidence.ts";

export interface MemorySync { processed: number; remembered: number; skipped: number; failures: { actorId: string; reason: string }[]; }
const safeErrors = new Set(["memory_proposal_invalid", "memory_evidence_invalid", "memory_window_stale", "memory_source_actor_mismatch", "memory_cognition_too_large", "prepared_stale", "prepared_expired", "prepared_cancelled", "kernel_unavailable", "host_closed"]);

/** One bounded window per actor per invocation. No full log or commit handle reaches the generator. */
export async function consolidateMemory(host: EvidenceHost, flush = false, signal?: AbortSignal): Promise<MemorySync> {
  const result: MemorySync = { processed: 0, remembered: 0, skipped: 0, failures: [] };
  const memory = host.service<MemoryV1>(MEMORY_V1);
  if (!memory) return result;
  const generator = host.service<MemoryGeneratorV1>(MEMORY_GENERATOR_V1);
  if (!generator) throw Error("memory_generator_missing");
  for (const actorId of memory.actors()) {
    if (signal?.aborted) break;
    try {
      const brief = memory.plan(actorId, flush);
      if (!brief) continue;
      const window = brief.window;
      const prepared = host.prepare({ id: `memory:${JSON.stringify([actorId, window.after, window.through])}`, type: MEMORY_COMMIT, payload: window }, signal);
      if (prepared.kind === "committed") continue;
      try {
        const proposal = parseMemoryProposal(await generator.generate(structuredClone(brief), signal));
        host.executePrepared(prepared.ticket, proposal);
        result.processed++; if (proposal.remember) result.remembered++; else result.skipped++;
      } finally { try { host.cancelPrepared(prepared.ticket); } catch { /* may already be closed */ } }
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      result.failures.push({ actorId, reason: error instanceof ModelError ? error.code : safeErrors.has(code) ? code : "memory_generation_failed" });
    }
  }
  return result;
}

export async function openMemoryWorld(profile: WorldProfile, path = ":memory:", signal?: AbortSignal) {
  const opened = await openEvidenceWorld(profile, path);
  try { return { ...opened, memory: await consolidateMemory(opened.host, false, signal) }; }
  catch (error) { await opened.host.close(); throw error; }
}

/** Explicit application integration; outputs are separated from the world receipt. */
export async function runMemoryTurn(host: EvidenceHost, turn: TurnV1, input: TurnRequest, signal?: AbortSignal) {
  const committed = await runEvidenceTurn(host, turn, input, signal);
  return { ...committed, memory: await consolidateMemory(host, false, signal) };
}
