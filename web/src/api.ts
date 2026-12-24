import type {
  ActionInterpretationResult,
  ExtraSetting,
  KeyPatch,
  ModelTestResult,
  PromptLayoutConfig,
  PromptPresetsResponse,
  SocialAction,
  ActorCue,
  AssetsIndex,
  PhoneStateView,
  PlayerStateProjection,
  RuntimeInfo,
  SavesOverview,
  StartReview,
  WebModelsConfig,
  WebModelsPublicView,
} from "./types.ts";

export type { ExtraSetting, StartReview };

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    if (res.status === 404 && data?.error === "missing_model_route") {
      throw new Error("当前后端缺少模型接口。请重启 WorldSeed 服务，再刷新页面。");
    }
    throw new Error(data?.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export interface SpeakStreamCallbacks {
  onThinking?: (info: { actor: string; step: number; total: number }) => void;
  onActorReplied?: (info: { actor: string; step: number; total: number }) => void;
  onPartial?: (state: PlayerStateProjection) => void;
}

export const api = {
  getWspMap: <T = unknown>() => requestJson<T>("/api/wsp/map"),
  respondScene:(token:string,answer:"accept"|"decline")=>requestJson<PlayerStateProjection>("/api/scene/respond",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token,answer})
  }),
  continueScene:(cursor:string,signal:AbortSignal)=>requestJson<PlayerStateProjection>("/api/scene/continue",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({cursor}),signal
  }),
  getState: () => requestJson<PlayerStateProjection>("/api/state"),
  getRuntimeInfo: () => requestJson<RuntimeInfo>("/api/runtime-info"),
  catchUp: () => requestJson<PlayerStateProjection>("/api/catch-up", { method: "POST" }),
  getAssetsIndex: () => requestJson<AssetsIndex>("/api/assets-index"),
  newGame: () => requestJson<PlayerStateProjection>("/api/new-game", { method: "POST" }),
  previewOpening: (answers: Record<string, string>) =>
    requestJson<{ preview: { location: string; date?: string; time?: string } }>("/api/opening/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers }),
    }),
  previousOpening: () => requestJson<{number:number;answers:Record<string,string>}>("/api/opening/previous",{
    method:"POST",headers:{"Content-Type":"application/json"},body:"{}",
  }),
  reviewOpening: (answers: Record<string,string>, mode: StartReview["mode"], signal?:AbortSignal) =>
    requestJson<StartReview>("/api/opening/review", {
      method:"POST", signal, headers:{"Content-Type":"application/json"}, body:JSON.stringify({answers,mode}),
    }),
  confirmOpening: (answers: Record<string, string>, review: StartReview) =>
    requestJson<PlayerStateProjection>("/api/opening/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers, save: review.save, review: { settings:review.settings,participate:review.participate, profile: review.profile, scene: review.scene,
        location:review.location, identity:review.identity, home:review.home, routine:review.routine,
        item:review.item,relationships:review.relationships } }),
    }),
  interpretAction: (input: string, narrative = false) =>
    requestJson<ActionInterpretationResult>("/api/action/interpret", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input, narrative, automatic:!narrative }),
    }),
  confirmAction: (id: string, recipients: string[]) =>
    requestJson<{ state: PlayerStateProjection; outcome: unknown }>("/api/action/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, recipients }),
    }),
  cancelAction: (id: string) =>
    requestJson<{ speech: string | null }>("/api/action/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }),
  speak: (text: string, recipients: string[],action?:string) =>
    requestJson<PlayerStateProjection>("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, recipients,action }),
    }),
  async speakStream(
    text: string,
    recipients: string[],
    callbacks: SpeakStreamCallbacks = {},
    signal?: AbortSignal,
    action?:string,
  ): Promise<PlayerStateProjection> {
    const res = await fetch("/api/speak/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, recipients,action }),
      signal,
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error ?? `HTTP ${res.status}`);
    }
    if (!res.body) {
      return api.speak(text, recipients,action);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalState: PlayerStateProjection | null = null;
    let streamError: string | null = null;

    const processBlock = (block: string) => {
      let eventName = "message";
      const dataLines: string[] = [];
      for (const rawLine of block.split(/\r?\n/)) {
        if (rawLine.startsWith("event:")) eventName = rawLine.slice(6).trim();
        else if (rawLine.startsWith("data:")) dataLines.push(rawLine.slice(5).trim());
      }
      if (dataLines.length === 0) return;
      const payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
      if (eventName === "thinking") {
        callbacks.onThinking?.(payload as { actor: string; step: number; total: number });
      } else if (eventName === "actor_replied") {
        callbacks.onActorReplied?.(payload as { actor: string; step: number; total: number });
      } else if (eventName === "partial") {
        callbacks.onPartial?.((payload as { state: PlayerStateProjection }).state);
      } else if (eventName === "done") {
        finalState = (payload as { state: PlayerStateProjection }).state;
      } else if (eventName === "error") {
        streamError = String(payload.error ?? "internal_error");
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? "";
        for (const block of parts) {
          if (block.trim()) processBlock(block);
        }
      }
      if (buffer.trim()) processBlock(buffer);
    } finally {
      reader.releaseLock();
    }

    if (streamError) throw new Error(streamError);
    if (!finalState) throw new Error("turn_stream_incomplete");
    return finalState;
  },
  move: (destination: string) =>
    requestJson<PlayerStateProjection>("/api/move", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ destination }),
    }),
  setReferences:(enabled:boolean)=>requestJson<{enabled:boolean}>("/api/scene-references",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled})
  }),
  travel:(destination:string,companion?:string,knock?:boolean)=>requestJson<PlayerStateProjection>("/api/move",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({destination,companion,knock,continuous:true})
  }),
  wait: (seconds: number,action?:string) =>
    requestJson<PlayerStateProjection>("/api/wait", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seconds, action, narration:action!==undefined }),
    }),
  setCue: (cue: ActorCue) =>
    requestJson<PlayerStateProjection>("/api/cue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cue),
    }),
  getSaves: () => requestJson<SavesOverview>("/api/saves"),
  saveCheckpoint: (label?: string) =>
    requestJson<{ saved: { number: number; label: string }; saves: SavesOverview }>("/api/saves/checkpoint", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: label ?? "" }),
    }),
  loadCheckpoint: (number: number, label?: string) =>
    requestJson<{ state: PlayerStateProjection; saves: SavesOverview }>("/api/saves/load", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number, label }),
    }),
  resumeBranch: (number: number) =>
    requestJson<{ state: PlayerStateProjection; saves: SavesOverview }>("/api/saves/resume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number }),
    }),
  deleteSave: (number: number) =>
    requestJson<{ state: PlayerStateProjection; saves: SavesOverview }>("/api/saves/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number }),
    }),
  social: (action: SocialAction) => requestJson<PhoneStateView>("/api/phone/social", {
    method:"POST", headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...action,requestId:crypto.randomUUID()})
  }),
  getPhone: () => requestJson<PhoneStateView>("/api/phone"),
  addPhoneContact: (actor: string) =>
    requestJson<PhoneStateView>("/api/phone/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actor }),
    }),
  createPhoneGroup: (title: string, members: string[]) =>
    requestJson<PhoneStateView>("/api/phone/group", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, members }),
    }),
  sendPhoneMessage: (threadId: number, text: string) =>
    requestJson<PhoneStateView>("/api/phone/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId, text }),
    }),
  readPhoneThread: (threadId: number) =>
    requestJson<PhoneStateView>("/api/phone/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId }),
    }),
  addPhonePlan: (date: string, time: string, title: string) =>
    requestJson<PhoneStateView>("/api/phone/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date, time, title }),
    }),
  chooseStory: (save:number|undefined,choice:string) =>
    requestJson<PlayerStateProjection>("/api/story/choose", {
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({save,choice}),
    }),
  inventoryAction: (save:number|undefined, action:string, id:string, target?:string) =>
    requestJson<PlayerStateProjection>("/api/inventory/action", {
      method:"POST", headers:{"Content-Type":"application/json"},body:JSON.stringify({save,action,id,target}),
    }),
  dismissReminder: (id:number) => requestJson<PhoneStateView>("/api/phone/dismiss", {
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id}),
  }),
  cancelPhonePlan: (id: number) =>
    requestJson<PhoneStateView>("/api/phone/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    }),
  saveModelPreset: (id: string, model: WebModelsConfig["llm"]["models"][string]) =>
    requestJson<WebModelsPublicView & {runtimeWarning?:string}>("/api/models/preset", {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({id,model}),
    }),
  listModels: (kind: "llm" | "embedding", provider: string, baseUrl: string, key: string, signal: AbortSignal) =>
    requestJson<{models:string[];reason?:string}>("/api/models/list", {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({kind,provider,baseUrl,key}), signal,
    }),
  getModelsConfig: () => requestJson<WebModelsPublicView>("/api/models/config"),
  saveModelsConfig: (config: WebModelsConfig, keys?: KeyPatch) =>
    requestJson<WebModelsPublicView>("/api/models/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config, ...(keys ? { keys } : {}) }),
    }),
  testModelConnection: (kind: "llm" | "decision" | "embedding", preset?: string) =>
    requestJson<ModelTestResult>("/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, ...(preset ? { preset } : {}) }),
    }),
  getPrompts: () => requestJson<PromptPresetsResponse>("/api/prompts"),
  applyPromptLayout: (layout: PromptLayoutConfig, activePresetId?: string | null) =>
    requestJson<PromptPresetsResponse>("/api/prompts", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ layout, ...(activePresetId ? { activePresetId } : {}) }),
    }),
  savePromptPreset: (payload: {
    id?: string;
    name: string;
    description?: string;
    layout: PromptLayoutConfig;
    apply?: boolean;
  }) =>
    requestJson<PromptPresetsResponse>("/api/prompts/presets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  deletePromptPreset: (id: string) =>
    requestJson<PromptPresetsResponse>(`/api/prompts/presets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
};
