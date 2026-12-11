import { boot } from "../host/boot.ts";
import type { WorldProfile } from "../sdk/index.ts";
import type { DeclaredPlayerAction } from "../sdk/services/player-capability.ts";
import type { WorldMaintenanceServiceName } from "../sdk/services/world-maintenance.ts";
import { createCharacterActivation } from "./character-activation.ts";
import { createDeclaredActionSession } from "./declared-player-action.ts";
import { createOpeningSession } from "./opening.ts";
import { createStoryNodeQuery } from "./story-node-view.ts";
import { createWorldMaintenance } from "./world-maintenance.ts";

type PlayerWorldProfile = WorldProfile & { readonly maintenance?: readonly WorldMaintenanceServiceName[] };
type Session = ReturnType<typeof createDeclaredActionSession>;
type Settlement = Awaited<ReturnType<Session["confirm"]>>;

/** Trusted application entry for declared actions and optional event-based memory. */
export async function openPlayerWorld(profile: PlayerWorldProfile, path = ":memory:") {
  const host = await boot(profile, path);
  try {
    const maintenance = createWorldMaintenance(host, profile.maintenance);
    const activate = createCharacterActivation(host);
    const session = createDeclaredActionSession(host, activate);
    const opening = createOpeningSession(host);
    const storyNode = createStoryNodeQuery(host);
    const lifetime = new AbortController();
    let busy = false;
    let closing: Promise<void> | undefined;

    function checkReady() {
      if (lifetime.signal.aborted) throw Error("player_world_closed");
      if (busy) throw Error("player_world_busy");
    }

    async function exclusive<T>(run: () => Promise<T>): Promise<T> {
      checkReady();
      busy = true;
      try { return await run(); }
      finally { busy = false; }
    }

    function requireStarted() {
      if (opening && !opening.current()) throw Error("opening_required");
    }

    const maintain = () => {
      requireStarted();
      return maintenance.maintain(AbortSignal.any([lifetime.signal, AbortSignal.timeout(60_000)]));
    };

    // The action receipt stays authoritative even if a later model or projection fails.
    function commit(run: () => Promise<Settlement>) {
      return exclusive(async () => {
        requireStarted();
        maintenance.beforeCommit();
        const settled = await run();
        return { ...settled, maintenance: await maintain() };
      });
    }

    return {
      host,
      storyNode,
      startup: opening && !opening.current() ? {
        evidence: null, memory: { processed: 0, recorded: 0, failures: [] },
        cognition: { processed: 0, revised: 0, failures: [] }, pending: true, errors: [],
      } : await maintain(),
      opening: opening && {
        form: opening.form, preview: opening.preview, current: opening.current,
        confirm: (answers: unknown, signal?: AbortSignal) => exclusive(async () => {
          const receipt = opening.confirm(answers, signal);
          return { receipt, maintenance: await maintain() };
        }),
      },
      list: () => opening && !opening.current() ? [] : session.list(),
      interpret: (input: string, signal?: AbortSignal) => exclusive(() => {
        requireStarted();
        return session.interpret(input, signal);
      }),
      cancel(id: string) { checkReady(); return session.cancel(id); },
      confirm: (id: string, recipients: readonly string[] = [], signal?: AbortSignal) => commit(() => session.confirm(id, recipients, signal)),
      explicit: (action: DeclaredPlayerAction, signal?: AbortSignal) => commit(() => session.explicit(action, signal)),
      speak: (text: string, recipients: readonly string[], signal?: AbortSignal) => commit(() => session.speak(text, recipients, signal)),
      catchUp: () => exclusive(maintain),
      activateCharacter: activate && ((actorId: string, signal?: AbortSignal) => exclusive(async () => {
        requireStarted();
        const revision = host.history().at(-1)?.sequence ?? 0;
        const activationSignal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
        return (await activate([actorId], revision, activationSignal)) !== revision;
      })),
      close() {
        if (closing) return closing;
        lifetime.abort();
        session.close();
        return closing = host.close();
      },
    };
  } catch (error) {
    await host.close();
    throw error;
  }
}
