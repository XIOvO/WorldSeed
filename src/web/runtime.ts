import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createCharacterReferenceBuilder } from "./reference-context.ts";
import { enrichProjectionState } from "./runtime-projection.ts";
import { loadAssetPack } from "../adapters/asset-pack.ts";
import { openPlayerWorld } from "../adapters/player-world.ts";
import { createSaveManager } from "../adapters/save-manager.ts";
import {
  buildPlayerProjection,
  summarizeMaintenance,
  type ActorCue,
  type MaintenanceSummary,
  type PlayerStateProjection,
} from "../adapters/web-projection.ts";
import { createPresentationStore } from "../adapters/stage-presentation.ts";
import { openWebModelsStore } from "../adapters/web-models.ts";
import { openPromptPresetsStore } from "../adapters/prompt-presets.ts";
import type { createModelAccess } from "../adapters/model-access.ts";
import { configuredModels, modelRoute, parseModelConfig } from "../adapters/model-config.ts";
import { openStickers } from "../adapters/stickers.ts";
import { createJournal, journalCall, observeGame, journalMaintenance } from "../adapters/debug-journal.ts";
import { createTrace } from "../adapters/debug-panel.ts";
import { webDecisions } from "../adapters/web-decisions.ts";
import { TRANSCRIPT_CONTEXT_V1 } from "../sdk/services/dialogue-transcript.ts";
import { withDialogueWindow } from "../worlds/settled-campus.ts";
import { mountCif } from "../worlds/wsp/cif.ts";
import { expressionStage } from "../adapters/expression.ts";
import { UNIFIED_STORY_V1 } from "../sdk/services/unified-story.ts";
import { withSocialPhone } from "../worlds/phone.ts";
import { campaignTickets } from "../worlds/wsp/campaign.ts";
import { list as listWspPackages, load as loadWspPackage } from "../worlds/wsp/store.ts";
import type { Pack as WspPack } from "../worlds/wsp/format.ts";
import { decisionAdapter, offlineSocialAdapter, makeAdapter } from "../plugins/decision-v1-adapter/index.ts";
import { DECISION_V1 } from "../sdk/services/turn.ts";
import type { PluginModule, WorldProfile } from "../sdk/index.ts";
import { wrapDecisionObserver, type TurnObserver } from "./decision-observer.ts";
import { offlineStagePlugin, type DecisionObserve } from "./offline-stage.ts";
import { createSaveMeta } from "./save-meta.ts";
import type { WebWorld } from "./world.ts";

export interface WebServerOptions {
  /** World descriptor; defaults to the built-in world chosen by src/web-server.ts. */
  world?: WebWorld;
  debug?: boolean;
  debugDemo?: boolean;
  demoProtocol?: "json" | "hybrid";
  hybridStage?: boolean;
  modelAccess?: ReturnType<typeof createModelAccess>;
  modelsConfigPath?: string | null;
  promptLayoutPath?: string;
  allowRemote?: boolean;
  protocol?: "json" | "hybrid";
  decisionTransport?:typeof fetch;
  modelTestTransport?: typeof fetch;
  legacyPhone?: boolean;
  port?: number;
  host?: string;
  dataDir?: string;
  assetsDir?: string | null;
  game2Dir?: string | null;
  extractedDir?: string | null;
  illustrationsDir?: string | null;
  webDistDir?: string;
}

export type PlayerGame = Awaited<ReturnType<typeof openPlayerWorld>>;
type RuntimeMode = "offline-rule" | "offline-hybrid" | "model";

function loadInstalledWsp(library: string, packageId: string | undefined) {
  if (!packageId || !existsSync(library)) return { pack: null, summary: null };
  try {
    const installed = listWspPackages(library) as { id: string; version: string; title: string }[];
    const entry = installed.filter(p => p.id === packageId).at(-1);
    if (!entry) return { pack: null, summary: null };
    const pack = loadWspPackage(library, entry.id, entry.version);
    const summary = {
      id: entry.id, version: entry.version, title: entry.title,
      events: pack.events.length, facts: pack.facts.length, cognitions: pack.cognitions.length,
      relationships: pack.relationships.length, cif: pack.cif.length, corpus: pack.corpus.length,
      hooks: pack.hooks.length, presets: pack.presets.length,
      templates: { structure: pack.structure.length, examples: pack.examples.length, tiers: pack.tiers.length },
    };
    return { pack, summary };
  } catch {
    // Optional WSP library; fall back to built-in world content if unavailable.
    return { pack: null as WspPack | null, summary: null };
  }
}

function resolveLocalDirs(options: WebServerOptions, dataDir: string) {
  const dirs = {
    assetsDir: options.assetsDir ?? null,
    game2Dir: options.game2Dir ?? null,
    extractedDir: options.extractedDir ?? null,
    illustrationsDir: options.illustrationsDir ?? null,
  };
  const localConfigPath = join(dataDir, "web.json");
  if (Object.values(dirs).some(v => !v) && existsSync(localConfigPath)) {
    try {
      const cfg = JSON.parse(readFileSync(localConfigPath, "utf8")) as Partial<Record<keyof typeof dirs, unknown>>;
      for (const key of Object.keys(dirs) as (keyof typeof dirs)[]) {
        const value = cfg[key];
        if (!dirs[key] && typeof value === "string") dirs[key] = value;
      }
    } catch {
      // Ignore malformed optional local config; flags/env still apply.
    }
  }
  return dirs;
}

function apiKeyFromEnv(providerId: string) {
  const specific = process.env[`WORLDSEED_API_KEY_${providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`];
  const key = (specific ?? process.env.WORLDSEED_API_KEY ?? "").trim();
  if (!key) throw Error(`missing_api_key_${providerId}`);
  return key;
}

/** Owns every piece of mutable Web-session state; routes read and act through it. */
export async function createWebRuntime(options: WebServerOptions, world: WebWorld) {
  const host = options.host ?? "127.0.0.1";
  if (options.debug && host !== "127.0.0.1") throw Error("debug_loopback_required");
  const demo = options.debug && options.debugDemo
    ? await (await import("../debug-demo.ts")).debugDemo(options.demoProtocol)
    : undefined;
  const dataDir = options.dataDir ?? join(process.cwd(), "data");
  const worldLibrary = process.env.WSP_DB || join(dataDir, "world-packages.sqlite");
  const campaigns = campaignTickets(worldLibrary, join(dataDir, "campaigns"));
  const { pack: installedPack, summary: wspSummary } = loadInstalledWsp(worldLibrary, world.wspPackageId);
  const loadedWsp=installedPack&&world.alignCast?world.alignCast(installedPack):installedPack;
  const openingDates = world.openingDates(loadedWsp);
  const webDistDir = options.webDistDir ?? join(process.cwd(), "web", "dist");
  const dirs = resolveLocalDirs(options, dataDir);

  const assets = loadAssetPack(dirs.assetsDir, dirs.game2Dir, world.locationAliases);
  const modelsStore = openWebModelsStore(dataDir);
  const journal = options.debug ? createJournal(join(dataDir, "debug-journal"), modelsStore.redact) : undefined;
  const promptStore = openPromptPresetsStore(dataDir);
  const cueOverrides = new Map<string, ActorCue>();
  const expression=expressionStage(assets,cueOverrides);
  const presentations=createPresentationStore(expression);
  let lastMaintenance: MaintenanceSummary | undefined;
  let activeTurnObserver: TurnObserver | null = null;

  // ---- model access -------------------------------------------------------
  let modelAccess = options.modelAccess ?? null;
  let characterModelMeta: { provider: string; model: string; preset: string } | null = null;
  const externallyInjectedModel = Boolean(options.modelAccess || options.modelsConfigPath);
  if (!modelAccess && options.modelsConfigPath) {
    if (!options.allowRemote) throw Error("remote_models_require_allow_remote");
    const parsedCfg = parseModelConfig(JSON.parse(readFileSync(options.modelsConfigPath, "utf8")) as unknown);
    const route = modelRoute(parsedCfg, "character");
    characterModelMeta = { provider: route.model.provider, model: route.model.model, preset: route.preset };
    modelAccess = configuredModels(parsedCfg, apiKeyFromEnv, () => true);
  }
  if (!externallyInjectedModel) {
    const fromUi = modelsStore.createModelAccessFromConfig();
    if (fromUi.access) {
      modelAccess = fromUi.access;
      characterModelMeta = fromUi.meta;
    }
  }

  // ---- world profile ------------------------------------------------------
  let decisions=await webDecisions(modelsStore.decisionSettings(),!!modelAccess,options.decisionTransport);
  const offline=world.offlineProfile(loadedWsp);
  const original=loadedWsp?.tiers.length && loadedWsp.hooks.length
    ? mountCif(offline,loadedWsp,{id:"web",characters:loadedWsp.characters.map(c=>c.id),at:""},true):offline;
  const phoneConfig = original.plugins.find(p => p.module.id === "phone")?.config as { contacts: { actor: string }[] } | undefined;
  if (!phoneConfig) throw Error("web_world_phone_required");
  const contactActors = phoneConfig.contacts.map(c => c.actor);
  const catalog = options.legacyPhone ? null : openStickers(join(dataDir, "sticker-library"), contactActors);
  const unbound: WorldProfile = options.legacyPhone ? original : withSocialPhone({
    ...original,
    plugins: original.plugins.map(p => p.module === decisionAdapter
      ? { ...p, module: offlineSocialAdapter, config: { expressive: [...world.expressiveActors(contactActors)] } }
      : p),
  }, catalog?.list);
  let baseProfile=decisions.bind(unbound);
  const isRuleDecision = (m: PluginModule) => m === decisionAdapter || m === offlineSocialAdapter;

  let modelProtocol: "hybrid" | "json" = options.protocol
    ?? (externallyInjectedModel ? (options.hybridStage ? "hybrid" : "json") : modelsStore.getConfig().llm.protocol);
  const sceneReferences = { enabled: existsSync(join(dataDir, "scene-slices.json")) };
  const modelEntry = (trace?: ReturnType<typeof createTrace>,current?:()=>PlayerGame|undefined) => modelAccess!.character({
    protocol: modelProtocol,
    storyContext:!!loadedWsp?.hooks.length && [UNIFIED_STORY_V1,"world.player-capability.wsp.v1"].every(name=>
      original.plugins.some(p=>p.module.provides.includes(name))),
    reference:
      loadedWsp || world.openingLife
        ? createCharacterReferenceBuilder({
            world,
            loadedWsp,
            dataDir,
            baseProfileId: baseProfile.id,
            sceneReferences,
            decisions,
            modelsStore,
            current: () => current?.(),
          })
        : undefined,
    observe: trace?.observe,
    expressions:expression.labels,
    onPresentation: modelProtocol === "hybrid" ? (actorId, parts, requested) => presentations.stageCandidate(actorId, parts,undefined,requested) : undefined,
  });
  /** Offline decision module for the current mode, optionally traced for the debug panel. */
  const offlineDecision = (social: boolean, observe?: DecisionObserve): PluginModule => {
    const rule = observe ? makeAdapter(social, observe) : social ? offlineSocialAdapter : decisionAdapter;
    if (runtimeMode !== "offline-hybrid") return rule;
    return offlineStagePlugin(world.offlineStage, rule,
      (actorId, parts, emotion) => presentations.stageCandidate(actorId, parts, emotion), observe);
  };

  let runtimeMode: RuntimeMode = "offline-rule";
  let runtimeProtocol: "rule" | "hybrid" | "json" = "rule";
  let profile = baseProfile;

  let historyLines=32;
  function applyPromptLayout() {
    if (!modelAccess) return;
    if (options.promptLayoutPath) {
      const layout=JSON.parse(readFileSync(options.promptLayoutPath, "utf8"));
      modelAccess.setPromptLayout(layout);
      historyLines=layout.historyLines ?? 32;
      return;
    }
    trySetPromptLayout(promptStore.view().active);
  }

  /** Returns false when the model transport cannot accept a prompt layout. */
  function trySetPromptLayout(layout: Parameters<NonNullable<typeof modelAccess>["setPromptLayout"]>[0]): boolean {
    if (!modelAccess) return false;
    try {
      historyLines=(layout as {historyLines?:number}).historyLines ?? 32;
      modelAccess.setPromptLayout(layout);
      return true;
    } catch (err) {
      if (!(err instanceof Error && err.message === "messages_transport_required")) throw err;
      return false;
    }
  }

  function applyActiveRuntimeProfile() {
    if (modelAccess) {
      applyPromptLayout();
      runtimeMode = "model";
      runtimeProtocol = modelProtocol;
      const charEntry = modelEntry();
      profile = {
        ...baseProfile,
        id: `${baseProfile.id}-model-${modelProtocol}`,
        plugins: baseProfile.plugins.map(p => (isRuleDecision(p.module) ? charEntry : p)),
      };
      return;
    }
    const uiMode = externallyInjectedModel ? undefined : modelsStore.getConfig().activeMode;
    const hybrid = uiMode
      ? uiMode !== "offline-rule" && Boolean(options.hybridStage || uiMode === "offline-hybrid")
      : Boolean(options.hybridStage);
    runtimeMode = hybrid ? "offline-hybrid" : "offline-rule";
    runtimeProtocol = hybrid ? "hybrid" : "rule";
    profile = !hybrid ? baseProfile : {
      ...baseProfile,
      id: `${baseProfile.id}-hybrid`,
      plugins: baseProfile.plugins.map(p => isRuleDecision(p.module)
        ? { ...p, module: offlineDecision(p.module === offlineSocialAdapter) }
        : p),
    };
  }
  applyActiveRuntimeProfile();

  const dialogueChars = Object.keys(
    (baseProfile.plugins.find(p => p.module.id === "dialogue-agent")?.config as { characters?: Record<string, unknown> } | undefined)
      ?.characters ?? {},
  );
  const knownActors = [...new Set([...contactActors, ...dialogueChars])];
  mkdirSync(dataDir, { recursive: true });

  // ---- saves --------------------------------------------------------------
  let savesRoot = join(dataDir, "saves", profile.id);
  function buildSaveManager(active: WorldProfile) {
    savesRoot = join(dataDir, "saves", active.id);
    const observed = (plugins: WorldProfile["plugins"]) => plugins.map(plugin => ({
      ...plugin,
      module: wrapDecisionObserver(plugin.module, {
        onStart: actorId => activeTurnObserver?.onStart(actorId),
        onEnd: actorId => activeTurnObserver?.onEnd(actorId),
      }),
    }));
    const manager = createSaveManager(savesRoot, active, async (p, file) => {
      let opened:PlayerGame|undefined;
      const trace = !options.debug?undefined:createTrace(entry => { if (!("mode" in entry) || entry.mode==="offline") journalCall(entry); });
      const debugged = p.plugins.map(plugin => {
        if(plugin.module.id==="dialogue-agent" && p.plugins.some(x=>x.module.id==="context-builder" && x.module.inject.includes(TRANSCRIPT_CONTEXT_V1)))
          return {...plugin,module:withDialogueWindow(plugin.module,()=>historyLines)};
        if (modelAccess && plugin.module.id.startsWith("managed-") && plugin.module.provides.includes(DECISION_V1)) {
          return modelEntry(trace,()=>opened);
        }
        if (trace && (isRuleDecision(plugin.module) || plugin.module.id === "hybrid-stage-offline")) {
          const social = plugin.module === offlineSocialAdapter || plugin.config !== null;
          return { ...plugin, module: offlineDecision(social, trace.observe) };
        }
        return plugin;
      });
      opened=await openPlayerWorld({ ...p, plugins: observed(debugged) }, file);
      return Object.assign(opened,{trace});
    });
    if (journal) {
      const use = manager.use;
      manager.use = run => use(game => observeGame(game.host, knownActors, manager.current()?.number ?? null, () => run(game)));
    }
    return manager;
  }
  let saves = buildSaveManager(profile);
  const meta = createSaveMeta(() => savesRoot, world.relationLabels);

  async function ensureActiveSaveOpen() {
    if (saves.last() === undefined) {
      await saves.newGame(world.saveLabels.initial);
      return;
    }
    try {
      await saves.resume();
    } catch {
      await saves.newGame(world.saveLabels.recovered);
    }
  }

  async function hotReloadFromUi(): Promise<{ warning?: string }> {
    const settings=modelsStore.decisionSettings();
    const online=externallyInjectedModel?!!modelAccess:modelsStore.getConfig().activeMode==="model";
    if(externallyInjectedModel&&decisions.same(settings,online))return {};
    const fromUi = modelsStore.createModelAccessFromConfig();
    if(!externallyInjectedModel){
      modelAccess=fromUi.access;
      characterModelMeta=fromUi.meta;
      modelProtocol=fromUi.protocol;
    }
    if(!decisions.same(settings,!!modelAccess)){
      const previous=decisions;
      decisions=await webDecisions(settings,!!modelAccess,options.decisionTransport);
      baseProfile=decisions.bind(unbound);
      await previous.close();
    }
    applyActiveRuntimeProfile();
    await saves.close();
    saves = buildSaveManager(profile);
    await ensureActiveSaveOpen();
    return {warning:decisions.warning??fromUi.warning};
  }

  await ensureActiveSaveOpen();

  // ---- projections --------------------------------------------------------
  function currentSaveInfo() {
    const cur = saves.current();
    return cur ? { number: cur.number, label: cur.label } : null;
  }

  const graph = (baseProfile.plugins.find(p=>p.module.id==="navigation")?.config as
    {locations?:Record<string,string[]>}|undefined)?.locations;
  function projectState(game: PlayerGame): PlayerStateProjection {
    const save = currentSaveInfo();
    const view = buildPlayerProjection(
      profile.id,
      game,
      assets,
      save,
      cueOverrides,
      presentations.getForSave(save?.number ?? null),
      presentations.getAutoCues(),
      lastMaintenance,
      openingDates,
      world.spriteAlias,
    );
    return enrichProjectionState(view, game, {
      world,
      loadedWsp,
      graph,
      debug: options.debug,
    });
  }

  function recordMaintenance(raw: unknown) {
    const summary = summarizeMaintenance(raw);
    if (summary) { lastMaintenance = summary; journalMaintenance(summary); }
  }

  function recordProjectionMeta(projection: PlayerStateProjection) {
    const cur = saves.current();
    if (cur) meta.record(cur.number, projection);
  }

  /** Auto emotion from a committed turn supersedes a manual emotion cue; outfit/pose persist. */
  function applyAutoEmotionUpdates(updatedActors: readonly string[]) {
    for (const actorId of updatedActors) {
      const manual = cueOverrides.get(actorId);
      if (!manual) continue;
      if (manual.outfit || manual.pose) cueOverrides.set(actorId, { actorId, outfit: manual.outfit, pose: manual.pose });
      else cueOverrides.delete(actorId);
    }
  }

  /** Commit staged presentations for a settled turn and return the fresh projection. */
  function commitTurn(game: PlayerGame, before: PlayerStateProjection) {
    const committed = projectState(game);
    applyAutoEmotionUpdates(presentations.commitTurn(currentSaveInfo()?.number ?? null, before.transcript.length, committed.transcript));
    return projectState(game);
  }

  /** Clear per-save presentation state after switching saves. */
  function resetSession() {
    cueOverrides.clear();
    presentations.resetAll();
    lastMaintenance = undefined;
  }

  function savesOverview() {
    return meta.overview(saves.list(), saves.current()?.number ?? null);
  }

  function listIllustrations(): string[] {
    const dir = dirs.illustrationsDir;
    if (!dir || !existsSync(dir)) return [];
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter(e => e.isFile() && /\.(webp|png|jpe?g)$/i.test(e.name))
        .map(e => `/illustrations/${encodeURIComponent(e.name)}`)
        .sort();
    } catch {
      return [];
    }
  }

  // Prime sidecar metadata for the active save on startup.
  await saves.use(game => recordProjectionMeta(projectState(game)));

  return {
    sceneReferences, graph, options, world, host, demo, journal, dataDir, worldLibrary, campaigns, loadedWsp, wspSummary, openingDates,
    webDistDir, dirs, assets, modelsStore, promptStore, presentations, catalog, cueOverrides, meta,
    knownActors, contactActors,
    get decisions(){return decisions;},
    get saves() { return saves; },
    get profile() { return profile; },
    get modelAccess() { return modelAccess; },
    get characterModelMeta() { return characterModelMeta; },
    get runtimeMode() { return runtimeMode; },
    get runtimeProtocol() { return runtimeProtocol; },
    setTurnObserver(observer: TurnObserver | null) { activeTurnObserver = observer; },
    trySetPromptLayout, ensureActiveSaveOpen, hotReloadFromUi, currentSaveInfo, projectState,
    recordMaintenance, recordProjectionMeta, commitTurn, resetSession, savesOverview, listIllustrations,
  };
}

export type WebRuntime = Awaited<ReturnType<typeof createWebRuntime>>;
