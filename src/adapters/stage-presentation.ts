import type { Presentation } from "../plugins/decision-pi/public.ts";
import type { ActorCue, TranscriptLine } from "./web-projection.ts";

export interface StagePresentationPart {
  type: "dialogue" | "action";
  text: string;
}

export interface LinePresentation {
  parts: StagePresentationPart[];
  emotion?: string;
  subtitle?: string;
}

const KNOWN_EMOTIONS = new Set([
  "angry",
  "annoyed",
  "apologetic",
  "awkward",
  "awkward_smile",
  "cold",
  "disgusted_side_eye",
  "exasperated",
  "gentle",
  "happy",
  "joy",
  "neutral",
  "pout",
  "sad",
  "serious",
  "shy",
  "shy_happy",
  "shy_smile",
  "sigh",
  "smile",
  "smug",
  "smug_deadpan",
  "stern",
  "surprised",
  "teasing",
  "tsundere",
  "uneasy",
  "worried",
]);

const EMOTION_RULES: readonly [string, readonly string[]][] = [
  ["disgusted_side_eye", ["斜眼", "嫌弃", "轻蔑", "鄙视", "白眼"]],
  ["tsundere", ["傲娇", "口是心非", "别扭"]],
  ["shy_smile", ["娇羞", "羞笑", "害羞微笑", "脸红微笑"]],
  ["shy", ["害羞", "脸红", "腼腆", "红着脸", "耳朵发红", "心动", "纯情", "blush", "embarrass"]],
  ["awkward_smile", ["苦笑", "尴尬笑", "挠头", "圆场", "敷衍笑"]],
  ["awkward", ["尴尬", "心虚", "不好意思", "局促"]],
  ["apologetic", ["抱歉", "歉意", "对不起", "不好意思", "愧疚"]],
  ["exasperated", ["无奈", "无语", "半月眼", "头疼", "扶额", "吐槽"]],
  ["sigh", ["叹气", "轻叹", "闭眼", "沉思", "思索", "长叹"]],
  ["surprised", ["惊讶", "吃惊", "震惊", "意外", "挑眉", "吓一跳", "愣住", "一愣", "诧异", "shock"]],
  ["pout", ["鼓嘴", "赌气", "撅嘴", "撒娇抱怨"]],
  ["angry", ["生气", "愤怒", "暴怒", "炸毛", "怒", "严厉", "发火", "训", "mad", "furious"]],
  ["annoyed", ["不满", "不爽", "皱眉", "微嗔", "烦躁", "咬牙", "警戒", "蹙眉"]],
  ["sad", ["难过", "低落", "委屈", "失落", "沮丧", "伤心", "自责", "受挫", "快哭"]],
  ["worried", ["担忧", "担心", "困扰", "为难", "紧张", "犹豫", "慌张", "焦急"]],
  ["uneasy", ["不安", "动摇", "忐忑"]],
  ["teasing", ["坏笑", "捉弄", "调侃", "打趣", "戏谑"]],
  ["smug", ["得意", "自信", "饶有兴味", "意味深长", "胸有成竹"]],
  ["cold", ["冷淡", "冷漠", "收起笑容", "冰冷", "疏离"]],
  ["stern", ["冷峻", "对峙", "肃然", "审视"]],
  ["serious", ["严肃", "认真", "专注", "凝重", "思考", "倾听", "坦率", "冷静"]],
  ["joy", ["大笑", "兴奋", "超开心", "畅快", "欢快", "灿笑"]],
  ["happy", ["开心", "高兴", "元气", "开朗", "愉快", "雀跃", "喜悦"]],
  ["gentle", ["温柔", "温和", "柔和", "放松", "释然", "安心", "舒缓", "浅笑", "relaxed", "calm"]],
  ["smile", ["微笑", "笑", "轻快", "嘴角微扬", "唇角", "弯起眼"]],
  ["neutral", ["平静", "淡然", "安静", "默认", "如常", "正常", "恢复平静"]],
];

/**
 * Maps free-form Chinese or English emotion descriptions (e.g. from hybrid `<state>`
 * or `<action>` cues) to a canonical manifest emotion tag.
 */
export function inferEmotionTag(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (KNOWN_EMOTIONS.has(lower)) return lower;
  for (const [tag, keywords] of EMOTION_RULES) {
    for (const kw of keywords) {
      if (lower.includes(kw)) return tag;
    }
  }
  return null;
}

/**
 * Extracts only stage-playable parts (`dialogue` / `action`) from hybrid presentation parts.
 */
export function filterStageParts(parts: readonly Presentation[]): StagePresentationPart[] {
  const out: StagePresentationPart[] = [];
  for (const part of parts) {
    if (part.type === "dialogue" || part.type === "action") {
      const text = part.text.trim();
      if (text) out.push({ type: part.type, text });
    }
  }
  return out;
}

interface PendingCandidate {
  actorId: string;
  requested?:string;
  parts: StagePresentationPart[];
  emotion?: string;
}

/**
 * Ephemeral in-memory presentation store for the local Web bridge.
 * Never mutates Kernel state or SQLite save formats; only binds staged candidates
 * to utterances that actually committed into the transcript.
 */
export function createPresentationStore(stage?:{
  labels:(actor:string)=>readonly string[];
  committed:(actor:string,requested:string|undefined,selected:string|undefined,explicit:boolean)=>void;
}) {
  let pending: PendingCandidate[] = [];
  const bySave = new Map<number, Map<number, LinePresentation>>();
  const autoCues = new Map<string, ActorCue>();

  function getSaveMap(saveNumber: number): Map<number, LinePresentation> {
    let map = bySave.get(saveNumber);
    if (!map) {
      map = new Map<number, LinePresentation>();
      bySave.set(saveNumber, map);
    }
    return map;
  }

  function stageCandidate(actorId: string, parts: readonly Presentation[], emotionText?: string | null,requested?:string) {
    const stageParts = filterStageParts(parts);
    const inferred = inferEmotionTag(emotionText)
      ?? inferEmotionTag(stageParts.filter(p => p.type === "action").map(p => p.text).join(" "));
    if (stageParts.length === 0 && !inferred) return;
    pending.push({
      actorId,requested,
      parts: stageParts,
      emotion: inferred ?? undefined,
    });
  }

  function discardPending() {
    pending = [];
  }

  /**
   * Binds staged presentation candidates to newly committed transcript lines.
   * Returns actors whose auto-cue emotion changed in this turn.
   */
  function commitTurn(
    saveNumber: number | null,
    prevLength: number,
    transcript: readonly TranscriptLine[],
  ): string[] {
    const staged = pending;
    pending = [];
    if (staged.length === 0 || saveNumber === null || transcript.length <= prevLength) return [];

    const saveMap = getSaveMap(saveNumber);
    const updatedActors: string[] = [];
    const remaining = [...staged];

    for (let i = prevLength; i < transcript.length; i++) {
      const line = transcript[i];
      if (!line.speaker) continue;
      const idx = remaining.findIndex(c => c.actorId === line.speaker);
      if (idx < 0) continue;
      const [matched] = remaining.splice(idx, 1);
      const explicit=!!matched.requested && !!stage?.labels(line.speaker).includes(matched.requested);
      if(explicit)matched.emotion=matched.requested;
      stage?.committed(line.speaker,matched.requested,matched.emotion,explicit);
      saveMap.set(line.index, {
        parts: matched.parts,
        emotion: matched.emotion,
      });
      if (matched.emotion) {
        autoCues.set(line.speaker, { actorId: line.speaker, emotion: matched.emotion });
        updatedActors.push(line.speaker);
      }
    }

    return updatedActors;
  }

  function getForSave(saveNumber: number | null): ReadonlyMap<number, LinePresentation> | undefined {
    return saveNumber === null ? undefined : bySave.get(saveNumber);
  }

  function getAutoCues(): ReadonlyMap<string, ActorCue> {
    return autoCues;
  }

  function resetAll() {
    pending = [];
    autoCues.clear();
  }

  return {
    stageCandidate,
    discardPending,
    commitTurn,
    getForSave,
    getAutoCues,
    resetAll,
  };
}
