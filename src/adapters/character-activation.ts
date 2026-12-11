import type { boot } from "../host/boot.ts";
import {
  CHARACTER_INITIALIZER_V1, CIF_ACTIVATION_V1, CIF_INITIALIZE,
  type CharacterInitializerV1, type CifActivationV1,
} from "../sdk/services/character-activation.ts";

type Host = Awaited<ReturnType<typeof boot>>;

export function createCharacterActivation(host: Host) {
  const cif = host.service<CifActivationV1>(CIF_ACTIVATION_V1);
  if (!cif) return undefined;
  const initializer = host.service<CharacterInitializerV1>(CHARACTER_INITIALIZER_V1);
  if (!initializer) throw Error("character_initializer_missing");

  return async (actors: readonly string[], revision: number, signal: AbortSignal): Promise<number> => {
    let expected = revision;
    for (const actorId of new Set(actors)) {
      signal.throwIfAborted();
      if (cif.status(actorId) !== "pending") continue;
      const request = { id: `cognition:initialize:${actorId}`, type: CIF_INITIALIZE, payload: { actorId } };
      const prepared = host.prepare(request, signal);
      if (prepared.kind === "committed") throw Error("cif_activation_stale");
      try {
        if (prepared.ticket.revision !== expected) throw Error("cif_activation_stale");
        const brief = cif.brief(actorId);
        let cancel!: () => void;
        const aborted = new Promise<never>((_, reject) => {
          cancel = () => reject(signal.reason);
        });
        signal.addEventListener("abort", cancel, { once: true });
        let draft;
        try {
          signal.throwIfAborted();
          draft = await Promise.race([aborted, initializer.generate(structuredClone(brief), signal)]);
        } finally { signal.removeEventListener("abort", cancel); }
        signal.throwIfAborted();
        expected = host.executePrepared(prepared.ticket, draft).revision;
      } finally {
        try { host.cancelPrepared(prepared.ticket); }
        catch (error) { if (!signal.aborted) throw error; }
      }
    }
    return expected;
  };
}
