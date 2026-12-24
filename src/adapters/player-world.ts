import { randomUUID } from "node:crypto";
import { PERCEPTION_V1, RECORD_RECOGNITION, type RecognitionUpdate } from "../sdk/services/perception.ts";
import { PHONE_V1, type PhoneV1 } from "../sdk/services/phone.ts";
import { phoneSession } from "./phone.ts";
import { playerLayout } from "./cif-store.ts";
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
  const host = await boot(profile, path, playerLayout(profile));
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

    const phoneView = host.service<PhoneV1>(PHONE_V1);
    const phone = phoneView && phoneSession(phoneView, () => { checkReady(); requireStarted(); },
      (type, payload, id, actor) => exclusive(async () => {
        requireStarted();
        maintenance.beforeCommit();
        if (actor && activate) await activate([actor], host.latestSequence(), lifetime.signal);
        const receipt = host.execute({id,type,payload});
        return { receipt, maintenance: await maintain() };
      }));
    return {
      host,
      phone,
      storyNode,
      startup: opening && !opening.current() ? {
        evidence: null, memory: { processed: 0, recorded: 0, failures: [] },
        cognition: { processed: 0, revised: 0, failures: [] }, pending: true, errors: [],
      } : await maintain(),
      opening: opening && {
        form: opening.form, preview: opening.preview, current: opening.current,
        confirm: (answers: unknown, signal?: AbortSignal, extras?:import("./opening.ts").OpeningExtras) => exclusive(async () => {
          const receipt = opening.confirm(answers, signal, extras);
          return { receipt, maintenance: await maintain() };
        }),
      },
      storyEvent:(type:"wsp.respond"|"talk.ambient"|"wsp.choose"|"wsp.introduce"|"wsp.react"|"wsp.observe",payload:Record<string,string>)=>exclusive(async()=>{
        requireStarted();
        if(type==="talk.ambient")maintenance.beforeCommit();
        const receipt=host.execute({id:randomUUID(),type,payload});
        return {receipt,maintenance:await maintain()};
      }),
      itemAction: (action:string,id:string,target?:string) => exclusive(async()=>{
        requireStarted();
        maintenance.beforeCommit();
        const receipt=host.execute({id:randomUUID(),type:"items.act",payload:{action,id,...(target?{target}:{})}});
        return {receipt,maintenance:await maintain()};
      }),
      list: () => opening && !opening.current() ? [] : session.list(),
      interpret: (input: string, signal?: AbortSignal) => exclusive(() => {
        requireStarted();
        return session.interpret(input, signal);
      }),
      cancel(id: string) { checkReady(); return session.cancel(id); },
      confirm: (id: string, recipients: readonly string[] = [], signal?: AbortSignal) => commit(() => session.confirm(id, recipients, signal)),
      explicit: (action: DeclaredPlayerAction, signal?: AbortSignal) => commit(() => session.explicit(action, signal)),
      speak: (text: string, recipients: readonly string[], signal?: AbortSignal) => commit(() => session.speak(text, recipients, signal)),
      // Only the trusted application may adjudicate an introduction against committed evidence.
      recordRecognition: host.service(PERCEPTION_V1) ? (update: RecognitionUpdate) => exclusive(async () => {
        requireStarted();
        const { observerId, targetId, evidenceId } = update;
        const id = "perception:" + JSON.stringify([observerId, targetId, evidenceId]);
        return host.execute({ id, type: RECORD_RECOGNITION, payload: { ...update } });
      }) : undefined,
      catchUp: () => exclusive(maintain),
      activateCharacter: activate && ((actorId: string, signal?: AbortSignal) => exclusive(async () => {
        requireStarted();
        const revision = host.latestSequence();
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
