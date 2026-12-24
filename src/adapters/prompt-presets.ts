import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tasks } from "./model-access.ts";
import { parseLayout, type Layout } from "./prompt-layout.ts";
import type { PromptPresetsView, SavedPromptPreset } from "./web-contracts.ts";

export type { PromptPresetsView, SavedPromptPreset };

interface PersistedPromptStore {
  active: Layout;
  activePresetId: string | null;
  customPresets: SavedPromptPreset[];
}

const BUILTIN_PRESETS: SavedPromptPreset[] = [
  {
    id: "oregairu-messages",
    name: "春物轻小说·顺眼自然（推荐）",
    description: "融合去生硬口语、微表情转化、反全知与禁油腻词表，兼顾《春物》吐槽感与自然流畅节奏",
    builtin: true,
    layout: {
      mode: "messages",
      mergeConsecutiveUsers: false,
      wrapHistoryReply: false,
      sendInstructions: true,
      instructions: [
        {
          id: "roleplay-style",
          task: "character",
          role: "system",
          priority: 100,
          enabled: true,
          content: "你正在扮演{{char}}。使用生活化、干脆顺眼的轻小说口语回应，见什么人说什么话：日常琐碎自然、严肃时直白利落。把内心拉扯、口是心非或小尴尬自然转化为微表情与小动作，绝不使用心理学术语、设定总结词或「设定/剧情/角色」等元词汇。",
        },
        {
          id: "dialogue-pace",
          task: "character",
          role: "system",
          priority: 90,
          enabled: true,
          content: "让对白本身的顿挫、语气词、反问与吐槽传递情绪，少用解说式语气描写；通常 1 到 3 句即可，允许沉默、转移话题或拒绝，不靠空洞反问原地打转。",
        },
        {
          id: "banned-cliches",
          task: "character",
          role: "system",
          priority: 85,
          enabled: true,
          content: "禁用油腻套词与翻译腔：禁止使用「嘴角勾起弧度」「手指泛白」「一丝」「近乎」「共犯」「眼神暗了暗」及频繁破折号（——）；动作描写避开「敲桌面/转笔/转烟盒/挑眉/叹气」等重复模板。",
        },
        {
          id: "action-detail",
          task: "character",
          role: "system",
          priority: 80,
          enabled: true,
          content: "当前位于{{location}}。坚持第三人称客观视角与反全知边界：只能依据亲历、当面告知或五感可见信息回应，严禁透视未说出口的心思。",
        },
        {
          id: "opening-style",
          task: "opening",
          role: "system",
          priority: 60,
          enabled: true,
          content: "开局旁白以“故事正在发生”的现场感官细节（光线、声音、神态、物品）直接切入，禁用元词汇与文学拔高，给玩家留下自主行动的余地。",
        },
      ],
    },
  },
  {
    id: "oregairu-cinematic",
    name: "春物·强对白低旁白（泉此方流）",
    description: "极简客观动作＋高密度角色交锋对白，不写多余环境铺陈与语气解说，适合侍奉部快节奏日常吐槽",
    builtin: true,
    layout: {
      mode: "messages",
      mergeConsecutiveUsers: false,
      wrapHistoryReply: false,
      sendInstructions: true,
      instructions: [
        {
          id: "dialogue-first",
          task: "character",
          role: "system",
          priority: 100,
          enabled: true,
          content: "当前扮演{{char}}（位于{{location}}）。以高密度口语对白推进互动，台词必须干脆、有信息量、有《春物》式的冷幽默或吐槽锋芒；禁止长段抒情、舞台剧腔与自我剖析。",
        },
        {
          id: "minimal-action",
          task: "character",
          role: "system",
          priority: 90,
          enabled: true,
          content: "严格压低旁白与动作占比：只写必要且具体的客观动作，不写「她轻哼道」「他无奈地叹气」等语气解说，直接让台词说话。禁用油腻词（「一丝」「近乎」「嘴角弧度」「手指泛白」）与频繁「——」。",
        },
        {
          id: "anti-omniscience",
          task: "character",
          role: "system",
          priority: 80,
          enabled: true,
          content: "严守反全知原则，不猜测或点破玩家未说出口的心理，不主动迎合或强行推进感情线。",
        },
        {
          id: "opening-minimal",
          task: "opening",
          role: "system",
          priority: 60,
          enabled: true,
          content: "开局旁白简短利落（80–120字），只交代当下可见的人、物与刚发生的一件小事。",
        },
      ],
    },
  },
  {
    id: "oregairu-immersion",
    name: "春物·沉浸细腻（咩咩/梁元改流）",
    description: "强化时间差感知、季节氛围与真实人际因果，不急于一回合结束事件，适合长线日常与严肃冲突",
    builtin: true,
    layout: {
      mode: "messages",
      mergeConsecutiveUsers: false,
      wrapHistoryReply: false,
      sendInstructions: true,
      instructions: [
        {
          id: "realistic-npc",
          task: "character",
          role: "system",
          priority: 100,
          enabled: true,
          content: "你正在扮演{{char}}，处于{{location}}。像现实中真实存在的高中生或教师一样行动：有自己的立场、顾虑、面子与小私心，不提供无条件的善意或特权。所有犹豫、借口或口是心非都必须化为具体言行与神态破绽。",
        },
        {
          id: "time-and-continuity",
          task: "character",
          role: "system",
          priority: 90,
          enabled: true,
          content: "保持严格的时间差感知与历史连贯：先核对当前时间、地点与最近发生的事再开口，不把数天或数周前的事说成「刚刚」，不强行跳跃剧情或一回合把所有事说死。",
        },
        {
          id: "prose-discipline",
          task: "character",
          role: "system",
          priority: 80,
          enabled: true,
          content: "句子主谓宾完整清晰，禁止语义模糊的翻译腔与残缺短句；禁用「设定/剧情/角色/展现」等元词汇，禁用「一丝/近乎/共犯/嘴角弧度」等网文套词，保持克制自然的轻小说质感。",
        },
        {
          id: "opening-immersion",
          task: "opening",
          role: "system",
          priority: 60,
          enabled: true,
          content: "开局场景贴合当前季节、天气光线与校园作息，客观呈现现场关系张力，不替玩家做决定。",
        },
      ],
    },
  },
  {
    id: "strict-compat",
    name: "严格交替兼容（Claude / 中转）",
    description: "合并相邻 user 消息并为历史 assistant 补齐 <reply> 包装，适配严格交替接口与中小模型",
    builtin: true,
    layout: {
      mode: "messages",
      mergeConsecutiveUsers: true,
      wrapHistoryReply: true,
      sendInstructions: true,
      instructions: [
        {
          id: "acting",
          task: "character",
          role: "system",
          priority: 100,
          enabled: true,
          content: "当前扮演{{char}}（位于{{location}}）。保持角色固有口癖与称呼，用自然口语化的轻小说对白回应，动作客观简练，禁用元词汇与油腻套词。",
        },
      ],
    },
  },
  {
    id: "legacy-sandbox",
    name: "单轮沙盒（Legacy）",
    description: "旧版单轮 user 数据块模式，适合对照排查或极端防注入场景",
    builtin: true,
    layout: {
      mode: "legacy",
    },
  },
];

function defaultStore(): PersistedPromptStore {
  return {
    active: structuredClone(BUILTIN_PRESETS[0].layout),
    activePresetId: BUILTIN_PRESETS[0].id,
    customPresets: [],
  };
}

function validPresetId(id: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id);
}

export function openPromptPresetsStore(dataDir: string) {
  const filePath = join(dataDir, "prompt-presets.json");
  let store: PersistedPromptStore = defaultStore();

  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedPromptStore>;
      const active = parsed.active ? parseLayout(parsed.active, tasks) : defaultStore().active;
      const customPresets: SavedPromptPreset[] = [];
      for (const item of Array.isArray(parsed.customPresets) ? parsed.customPresets : []) {
        if (!item || typeof item.id !== "string" || !validPresetId(item.id) || typeof item.name !== "string" || !item.name.trim()) continue;
        if (BUILTIN_PRESETS.some(b => b.id === item.id)) continue;
        try {
          customPresets.push({
            id: item.id,
            name: item.name.trim().slice(0, 64),
            description: typeof item.description === "string" ? item.description.trim().slice(0, 200) : "",
            layout: parseLayout(item.layout, tasks),
          });
        } catch {
          // Skip invalid persisted preset entries cleanly.
        }
      }
      store = {
        active,
        activePresetId: typeof parsed.activePresetId === "string" ? parsed.activePresetId : null,
        customPresets,
      };
    } catch {
      store = defaultStore();
    }
  }

  function persist() {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(filePath, JSON.stringify(store, null, 2), "utf8");
  }

  function view(): PromptPresetsView {
    return {
      active: structuredClone(store.active),
      activePresetId: store.activePresetId,
      presets: [...BUILTIN_PRESETS.map(p => structuredClone(p)), ...store.customPresets.map(p => structuredClone(p))],
    };
  }

  function applyLayout(rawLayout: unknown, presetId?: string | null): PromptPresetsView {
    const validated = parseLayout(rawLayout, tasks);
    store.active = validated;
    store.activePresetId = typeof presetId === "string" && presetId.trim() ? presetId.trim() : null;
    persist();
    return view();
  }

  function savePreset(raw: { id?: string; name: string; description?: string; layout: unknown; apply?: boolean }): PromptPresetsView {
    if (!raw || typeof raw.name !== "string" || !raw.name.trim()) throw Error("prompt_preset_name_invalid");
    const name = raw.name.trim().slice(0, 64);
    const description = typeof raw.description === "string" ? raw.description.trim().slice(0, 200) : "";
    const layout = parseLayout(raw.layout, tasks);
    const id =
      typeof raw.id === "string" && validPresetId(raw.id) && !BUILTIN_PRESETS.some(b => b.id === raw.id)
        ? raw.id
        : `custom-${Date.now()}`;
    const nextItem: SavedPromptPreset = { id, name, description, layout };
    const idx = store.customPresets.findIndex(p => p.id === id || p.name === name);
    if (idx >= 0) {
      store.customPresets[idx] = { ...nextItem, id: store.customPresets[idx].id };
    } else {
      if (store.customPresets.length >= 32) throw Error("prompt_presets_limit");
      store.customPresets.push(nextItem);
    }
    if (raw.apply) {
      store.active = structuredClone(layout);
      store.activePresetId = idx >= 0 ? store.customPresets[idx].id : id;
    }
    persist();
    return view();
  }

  function deletePreset(id: string): PromptPresetsView {
    if (BUILTIN_PRESETS.some(b => b.id === id)) throw Error("prompt_preset_builtin");
    const before = store.customPresets.length;
    store.customPresets = store.customPresets.filter(p => p.id !== id);
    if (store.customPresets.length === before) throw Error("prompt_preset_missing");
    if (store.activePresetId === id) store.activePresetId = null;
    persist();
    return view();
  }

  return { view, applyLayout, savePreset, deletePreset };
}
