import { readFileSync } from "node:fs";
import type { RoutineSpec } from "../plugins/schedule/index.ts";
import { storyPlaces, webStory } from "./wsp/web-story.ts";
import { characterBond } from "../plugins/character-bond/index.ts";
import { dailyMemoryStore } from "../plugins/daily-memory/index.ts";
import { offlineDailyGenerator } from "../plugins/daily-memory/offline-generator.ts";
import { BOND_CONTEXT_SOURCE } from "../sdk/services/bond.ts";
import { ruleAgent } from "../plugins/agent-rule/index.ts";
import { decisionAdapter } from "../plugins/decision-v1-adapter/index.ts";
import { agentDialogue, SPEECH_CAPABILITY } from "../plugins/dialogue-agent/index.ts";
import { DIALOGUE_EVIDENCE_PROJECTOR, dialogueEvidence } from "../plugins/evidence-dialogue/index.ts";
import { evidenceStore } from "../plugins/evidence/index.ts";
import { calendar, type CalendarConfig } from "../plugins/calendar/index.ts";
import { gmPlugin } from "../plugins/gm/index.ts";
import { inventory } from "../plugins/inventory/index.ts";
import type { InventoryConfig } from "../plugins/inventory/config.ts";
import { navigation } from "../plugins/navigation/index.ts";
import { phone } from "../plugins/phone/index.ts";
import { turnCoordinator } from "../plugins/turn-coordinator/index.ts";
import { mockTypedDecision } from "../plugins/typed-decision-mock/index.ts";
import type { Json, WorldProfile } from "../sdk/index.ts";
import { PHONE_OPPORTUNITY } from "../sdk/services/phone.ts";
import type { Pack } from "./wsp/format.ts";
import type { OpeningDateNode } from "../adapters/web-projection.ts";
import { activityClockWorld } from "./activity-clock-campus.ts";
import { declaredActionWorld } from "./declared-action-campus.ts";
import { eventEvidenceWorld } from "./event-evidence-campus.ts";
import { withWorldOpening } from "./opening-world.ts";
import { groupSettledWorld } from "./settled-campus.ts";

type Entry = WorldProfile["plugins"][number];


const CLUBROOM = "侍奉部部室";
const CLASSROOM = "教室";
const STAFF_ROOM = "职员室";
const STUDENT_COUNCIL = "学生会室";
const HOME_EC = "家庭科室";
const ROOFTOP = "天台";
const SCHOOL_GATE = "校门口";
const INAGE_STATION = "稻毛海岸站";
const MARINE_PIA = "永旺马林皮亚";
const HIKIGAYA_HOME = "比企谷家";
const YUIGAHAMA_HOME = "由比滨家";
const CHIBA_STATION = "千叶站";
const YUKINO_APT = "雪之下公寓";

interface OregairuClubData {
  ACTORS: string[];
  CAST_SPEC: {
    name: string;
    wspId: string;
    location: string;
    fallbackProfile: string;
    offlineReply: string;
    outreach?: { at: string; message: string };
  }[];
  OREGAIRU_ROUTINES: RoutineSpec[];
  VOICE_CUES: Record<string, string>;
  OREGAIRU_OPENING_DATES: OpeningDateNode[];
  openingLife: {
    locations: string[];
    actors: { name: string; key: string; location: string }[];
    items: string[];
  };
  openingConfig: Json;
  oregairuInventory: InventoryConfig;
  calendarConfig: CalendarConfig;
  locationGraph: Record<string, string[]>;
  travelTimes: Record<string, Record<string, number>>;
}

const DATA = JSON.parse(
  readFileSync(new URL("./oregairu-club.data.json", import.meta.url), "utf8"),
) as OregairuClubData;

const {
  ACTORS,
  CAST_SPEC,
  OREGAIRU_ROUTINES,
  VOICE_CUES,
  OREGAIRU_OPENING_DATES,
  openingLife,
  openingConfig,
  oregairuInventory,
  calendarConfig,
} = DATA;

export const OREGAIRU_CLUB_MEMBERS: readonly string[] = ACTORS;
export { OREGAIRU_OPENING_DATES, openingLife };

export function compileWspCharacterProfile(pack: Pack | null | undefined, wspId: string, fallback: string, at:string, query = ""): string {
  if (!pack) return fallback;
  const charRow = (pack.characters ?? []).find(c => String(c.id) === wspId);
  const parts: string[] = [];
  if (charRow?.description) parts.push(String(charRow.description));
  if (VOICE_CUES[wspId]) parts.push(`[说话腔调] ${VOICE_CUES[wspId]}`);

  const prioritySections = ["self-model","core-schema","needs","values","expression","social-model",
    "appraisal","possible-self","dream","commitment","self-concept","boundaries","expression-style"];
  const cifRows = (pack.cif ?? []).filter(r => String(r.owner) === wspId && r.asOf && r.asOf<=at).sort((a,b)=>String(b.asOf).localeCompare(String(a.asOf)));
  for (const sec of prioritySections) {
    const match = cifRows.find(r => String(r.section).toLowerCase() === sec);
    if (match?.text) {
      const limit = sec === "expression" || sec === "expression-style" ? 320 : 160;
      parts.push(`[${sec}] ${String(match.text).slice(0, limit)}`);
    }
  }

  const smRows = (pack.relationships ?? [])
    .filter(r => String(r.from) === wspId && r.availableFrom && r.availableFrom<=at && String(r.id).startsWith("sm-"))
    .slice(0, 3);
  if (smRows.length) {
    parts.push(
      `[social] ${smRows.map(r => `对${String(r.to)}：${String(r.text ?? "").slice(0, 90)}`).join("；")}`,
    );
  }

  const allCorpus = (pack.corpus ?? [])
    .filter(r => String(r.owner) === wspId && typeof r.text === "string" && r.text.trim());
  const availableCorpus = allCorpus.filter(r => r.availableFrom && r.availableFrom <= at);
  const pool = availableCorpus.length
    ? availableCorpus
    : [...allCorpus].sort((a, b) => String(a.availableFrom ?? "").localeCompare(String(b.availableFrom ?? "")));
  const qTokens = [...new Set(query.replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/).filter(t => t.length >= 2))];
  const rankedCorpus = qTokens.length
    ? [...pool].sort((a, b) => {
        const score = (t: string) => qTokens.reduce((n, k) => n + (t.includes(k) ? 1 : 0), 0);
        return score(String(b.text)) - score(String(a.text));
      })
    : pool;
  const corpusRows = rankedCorpus.slice(0, 8);
  const zhSample = CAST_SPEC.find(c => c.wspId === wspId)?.offlineReply;
  if (zhSample) {
    parts.push(`[中文语气示例] 「${zhSample}」`);
  }
  if (corpusRows.length) {
    parts.push(`[原著台词语感示范（仅参考说话腔调与用词，不可照搬剧情）] ${corpusRows.map(r => `「${String(r.text).slice(0, 120)}」`).join(" / ")}`);
  }

  const merged = parts.join("\n").trim();
  return merged.length > 0 ? merged.slice(0, 3200) : fallback;
}

const SOURCES = [{ service: DIALOGUE_EVIDENCE_PROJECTOR, eventType: "talk.spoke" }];
const CAPABILITIES = [SPEECH_CAPABILITY];

export type { OpeningDateNode };

export function buildOpeningDatesFromWsp(pack: Pack): OpeningDateNode[] {
  const byDate = new Map<string, {
    time: string;
    presetTitle?: string;
    calTitles: string[];
    events: { at: string; text: string }[];
  }>();
  const ensure = (date: string, time = "15:30") => {
    let entry = byDate.get(date);
    if (!entry) {
      entry = { time, calTitles: [], events: [] };
      byDate.set(date, entry);
    }
    return entry;
  };
  for (const p of pack.presets ?? []) {
    if (typeof p.at !== "string" || p.at.length < 10) continue;
    const date = p.at.slice(0, 10);
    const e = ensure(date, p.at.slice(11, 16) || "15:30");
    e.presetTitle = String(p.title ?? "");
    e.time = p.at.slice(11, 16) || e.time;
  }
  for (const c of pack.calendar ?? []) {
    if (typeof c.at !== "string" || c.at.length < 10) continue;
    const date = c.at.slice(0, 10);
    const e = ensure(date, c.at.slice(11, 16) || "09:00");
    if (typeof c.title === "string" && c.title.trim()) e.calTitles.push(c.title.trim());
  }
  for (const ev of pack.events ?? []) {
    if (typeof ev.at !== "string" || ev.at.length < 10) continue;
    const date = ev.at.slice(0, 10);
    const e = ensure(date, ev.at.slice(11, 16) || "15:30");
    if (typeof ev.text === "string" && ev.text.trim()) {
      e.events.push({ at: ev.at, text: ev.text.trim() });
    }
  }
  const eraFor = (iso: string): string => {
    const [y, m] = iso.split("-").map(Number);
    if (y <= 2015) return "前史 · 高一时期";
    if (y === 2016) {
      if (m <= 5) return "春 · 高二第一学期";
      if (m === 6) return "初夏 · 梅雨与期中后";
      if (m <= 8) return "盛夏 · 合宿与暑假";
      if (m <= 10) return "初秋 · 文化祭与体育祭";
      if (m === 11) return "深秋 · 修学旅行与选举";
      return "初冬 · 圣诞与真物";
    }
    if (m === 1) return "严冬 · 新年与志愿";
    if (m === 2) return "晚冬 · 情人节与舞会筹备";
    if (m === 3) return "早春 · 毕业礼与告白";
    return "新春 · 高三与侍奉部延续";
  };
  const nodes: OpeningDateNode[] = [];
  for (const date of [...byDate.keys()].sort()) {
    const entry = byDate.get(date)!;
    entry.events.sort((a, b) => a.at.localeCompare(b.at));
    const firstEv = entry.events[0]?.text ?? "";
    const shortHeadline = firstEv
      ? firstEv.split(/[。！？]/)[0].slice(0, 26) + (firstEv.split(/[。！？]/)[0].length > 26 ? "…" : "")
      : "";
    const title = entry.presetTitle || entry.calTitles[0] || shortHeadline || `${date} 校园日程`;
    const summary = firstEv || entry.calTitles.join(" · ") || "总武高常规校园日常。";
    const tags: string[] = [];
    if (entry.presetTitle) tags.push("推荐起点");
    if (entry.calTitles.length) tags.push("重要节点");
    if (entry.events.length >= 2) tags.push(`${entry.events.length}段剧情`);
    const hints: string[] = [];
    for (const ct of entry.calTitles.slice(0, 2)) hints.push(`📅 ${ct}`);
    for (const ev of entry.events.slice(0, 3)) {
      const t = ev.at.slice(11, 16);
      hints.push(`${t} ${ev.text.slice(0, 56)}${ev.text.length > 56 ? "…" : ""}`);
    }
    nodes.push({
      date,
      time: entry.time,
      title,
      era: eraFor(date),
      summary: summary.slice(0, 120) + (summary.length > 120 ? "…" : ""),
      tags: tags.length ? tags : ["原作剧情日"],
      storyHints: hints.slice(0, 4),
    });
  }
  return nodes.length ? nodes : [...OREGAIRU_OPENING_DATES];
}

export function fillOregairuOpeningDefaults(raw: Record<string, unknown>): Record<string, string> {
  const str = (k: string, fallback: string) => {
    const v = raw[k];
    return typeof v === "string" && v.trim() ? v.trim() : fallback;
  };
  const legacyName = str("name", "");
  const hasSplit = Boolean(str("family-name", "") || str("given-name", ""));
  const familyName = hasSplit
    ? str("family-name", "")
    : legacyName
      ? legacyName.slice(0, Math.min(2, legacyName.length))
      : "";
  const givenName = hasSplit
    ? str("given-name", "")
    : legacyName
      ? legacyName.slice(Math.min(2, legacyName.length)) || legacyName
      : "";
  return {
    "start-date": str("start-date", "2016-05-16"),
    "family-name": familyName,
    "given-name": givenName,
    appearance: str("appearance", "未填写"),
    personality: str("personality", "未填写"),
    background: str("background", "未填写"),
    ...(str("extra-settings","")?{"extra-settings":str("extra-settings","")}:{}),
    "past-experience": str("past-experience", "未填写"),
  };
}

// WSP owns the dates, participants and locations. This world supplies the optional player variation.
export const openingArc = {
  first:"v01-ev-02", next:"v01-ev-03", lead:"shizuka", partner:"hachiman",
  label:"参与职员室会面，了解侍奉部",
  guidance:"可以旁听、回应或改变行程。参观不代表入部，到场后由你决定。",
  invitation:(text:string)=>!/不用|别去|不去|不必|暂缓|改天|取消|无需|不要去/u.test(text) &&
    /(?:去|到|带|来|走|跟).{0,15}(?:侍奉部|部室)|(?:侍奉部|部室).{0,8}(?:去|走|见)/u.test(text),
  declined:(text:string)=>/^(?:我)?(?:决定|还是|暂时|并)?(?:不想|不打算|不会|不愿意|不|拒绝)(?:加入(?:这个)?(?:社团|侍奉部)?|入部|参加社团)(?:[。，,！!]|$)/u.test(text.trim()),
  acceptLabel:"确认加入侍奉部",
  earlyGreeting:"（从桌上的材料间抬起头。）进来吧。来得挺早，先坐一会儿。",
  attribution:"《回顾高中生活》及青春批判是比企谷八幡的作文。玩家固定为男性学生，比企谷八幡也是男生。即使先前对白有误，也不要追问玩家为何写了它。若玩家纠正，承认弄错对象并澄清。转向另一人时明确点名。",
  firstPrompt:"平冢静请两名学生分别谈谈独处和同伴关系，给两人互相吐槽的空间。不能假定玩家也写了同样的作文。不要提前宣布入部。",
  nextPrompt:"向部长介绍到访者，尊重他们各自的意愿。玩家仅到场，不能代替玩家同意或宣布已入部。",
  firstLine:"你们两个，别光顾着看窗外。比企谷，你先说说一个人有什么好处？另一位同学，你也可以反驳他。",
  nextLine:"先看看这里平时都做些什么吧。要不要参加，你自己决定。",
  result:"你已选择加入侍奉部。",
};
/** Full playable Oregairu Service Club + Chiba profile backed by wsp-oregairu when available. */
export function alignCast(pack:Pack):Pack {
  return {...pack,characters:pack.characters.map(c=>({...c,name:CAST_SPEC.find(s=>s.wspId===c.id)?.name??c.name}))};
}

export function oregairuClub(decisions: Entry | readonly Entry[], interpreter: Entry, wspPack?: Pack | null): WorldProfile {
  if(wspPack)wspPack=alignCast(wspPack);
  const decisionEntries = Array.isArray(decisions) ? decisions : [decisions];
  const charactersConfig: Record<string, { location: string; profile: string; reply: string }> = {};
  for (const c of CAST_SPEC) {
    charactersConfig[c.name] = {
      location: c.location,
      profile: c.fallbackProfile,
      reply: c.offlineReply,
    };
  }
  const locationGraph = structuredClone(DATA.locationGraph);
  const travelTimes = structuredClone(DATA.travelTimes);
  const places=wspPack?.hooks?.length?storyPlaces(wspPack,locationGraph,travelTimes,{
    "sobu-high":SCHOOL_GATE,"sobu-rooftop":ROOFTOP,"marine-pia":MARINE_PIA,"chiba-station":CHIBA_STATION,
    "sobu-class-2f":CLASSROOM,"sobu-home-ec-room":HOME_EC,"sobu-student-council":STUDENT_COUNCIL,
    "hikigaya-house":HIKIGAYA_HOME,"yuigahama-house":YUIGAHAMA_HOME,"yukinoshita-apartment":YUKINO_APT,
  }):null;
  const wspDefaultLocations: Record<string, string> = {
    "yukino-mother": YUKINO_APT,
    haruno: CHIBA_STATION,
  };
  if(places && wspPack) for(const c of wspPack.characters){
    const fallback=wspPack.hooks.find(h=>h.participants.includes(c.id));
    const location=places.get(c.location)??wspDefaultLocations[c.id]??places.get(fallback?.location);
    const existing=charactersConfig[c.name];
    if(location&&Object.hasOwn(locationGraph,location)){
      charactersConfig[c.name]={location,profile:existing?.profile??String(c.name),reply:existing?.reply??"……"};
    }
  }
  const mergedCalendar: CalendarConfig = wspPack
    ? {
        ...calendarConfig,
        activities: [
          ...calendarConfig.activities,
          ...(wspPack.calendar ?? [])
            .filter(c => typeof (c.at??c.date) === "string" && typeof c.title === "string")
            .map((c, i) => ({
              id: `wsp-cal-${i}-${String(c.id ?? i)}`,
              date: String(c.at??c.date).slice(0,10),
              time: c.at?.slice(11,16) || "15:30",
              title: String(c.title),
              public: true,
            })),
        ].slice(0, 64),
      }
    : calendarConfig;

  const seed: WorldProfile = {
    id: "oregairu-club",
    plugins: [
      {
        module: navigation,
        config: {
          start: CLUBROOM,
          locations: locationGraph,
        },
      },
      {
        module: agentDialogue,
        config: {
          characters: charactersConfig,
        },
      },
      { module: dialogueEvidence, config: null },
      { module: evidenceStore(SOURCES), config: { sources: SOURCES.map(source => ({ ...source })) } },
      ...decisionEntries,
      { module: turnCoordinator(CAPABILITIES), config: { capabilities: CAPABILITIES } },
    ],
  };

  const timed = groupSettledWorld(
    seed,
    travelTimes,
    "2016-05-16",
    15 * 3600 + 30 * 60,
  );
  const evidence = eventEvidenceWorld(timed, []);
  const opened = withWorldOpening(activityClockWorld(evidence), openingConfig);
  const withPhonePlugins: WorldProfile = {
    ...opened,
    plugins: [
      ...opened.plugins.map(entry=>entry.module.id==="day-clock"
        ? {...entry,config:{...entry.config as Record<string,Json>,allowOpeningDate:true}}
        : entry),
      { module: calendar, config: mergedCalendar },
      { module: inventory, config: oregairuInventory },
      {
        module: phone,
        config: {
          contacts: CAST_SPEC.map(c => ({ actor: c.name, name: c.name, ...(c.outreach ? { outreach: c.outreach } : {}) })),
        },
      },
      ...(places?[]:[{ module: gmPlugin([PHONE_OPPORTUNITY]), config: { providers: [PHONE_OPPORTUNITY], initialSecond: 15 * 3600 + 30 * 60 } }]),
      interpreter,
    ],
  };
  const bondActors = CAST_SPEC.map(c => ({
    name: c.name,
    initialScore: ACTORS.includes(c.name) ? 16 : 10,
    ...(ACTORS.includes(c.name) ? { memberScore: 28 } : {}),
    knownKey: "known-" + c.wspId,
  }));
  const withBondAndMemory: WorldProfile = {
    ...withPhonePlugins,
    plugins: [
      ...withPhonePlugins.plugins,
      { module: characterBond, config: { actors: bondActors } as Json },
      { module: offlineDailyGenerator, config: null },
      { module: dailyMemoryStore(BOND_CONTEXT_SOURCE, true, true), config: { cognitionSource: BOND_CONTEXT_SOURCE, actors: CAST_SPEC.map(c => c.name) } as Json },
    ],
  };
  const managed = places && wspPack ? webStory(withBondAndMemory,wspPack,places,openingArc,OREGAIRU_ROUTINES) : declaredActionWorld(withBondAndMemory, []);
  return { ...managed, id: "oregairu-club" };
}

/** Offline playable profile using deterministic rule replies (no API keys required). */
export function offlineOregairuClub(wspPack?: Pack | null): WorldProfile {
  const decision: readonly Entry[] = [
    {
      module: ruleAgent,
      config: {
        replies: Object.fromEntries([...(wspPack?.characters??[]).map(c=>[c.name,"……"]),...CAST_SPEC.map(c => [c.name, c.offlineReply])]),
      },
    },
    { module: decisionAdapter, config: null },
  ];
  const interpreter: Entry = {
    module: mockTypedDecision(request => {
      const st = request.state as { input?: string };
      const input = String(st.input ?? "").trim();

      // Step 1: action + speech classification (PLAYER_ACTION_INTERPRETER_V2)
      if ("action" in request.questions && "speech" in request.questions) {
        const actionQ = request.questions.action;
        const criteria = actionQ && actionQ.type === "choice" ? actionQ.criteria : {};
        const entries = Object.entries(criteria);
        const findKey = (pat: RegExp) => entries.find(([, desc]) => pat.test(desc))?.[0];

        const makeChoice = (key: string) => {
          const others = entries.length - 1;
          const rest = others > 0 ? 0.05 / others : 0;
          return {
            type: "choice" as const,
            choice: key,
            confidence: 0.95,
            probabilities: Object.fromEntries(entries.map(([k]) => [k, k === key ? (others > 0 ? 0.95 : 1) : rest])),
          };
        };

        const waitKey = findKey(/wait/i);
        if (waitKey && /(?:等|等待|稍候|待)\s*[1-9]\d{0,4}\s*(?:小时|分钟|分|秒)/.test(input)) {
          return {
            model: "offline-rule",
            answers: {
              action: makeChoice(waitKey),
              speech: { type: "boolean", probability: 0.1 },
              ...("silence" in request.questions ? { silence: { type: "boolean", probability: 0.1 } } : {}),
            },
          };
        }

        const inviteKey = findKey(/invite|companion|together/i);
        const moveKey = findKey(/move|travel|go to/i);
        const mentionsPlace = /(?:侍奉部|走廊|教室|职员室|学生会|网球场|家庭科|天台|校门|稻毛海岸|马林皮亚|比企谷家|由比滨家|雪之下公寓|千叶站|萨莉亚|港公园|海滨幕张|水族园)/.test(input);
        const wantsMove = mentionsPlace && /(?:去|前往|走到|回|离开)/.test(input);
        if (wantsMove) {
          if (inviteKey && /(?:一起|一同|陪|跟我|邀请)/.test(input)) {
            return {
              model: "offline-rule",
              answers: {
                action: makeChoice(inviteKey),
                speech: { type: "boolean", probability: 0.9 },
                ...("silence" in request.questions ? { silence: { type: "boolean", probability: 0.05 } } : {}),
              },
            };
          }
          if (moveKey) {
            return {
              model: "offline-rule",
              answers: {
                action: makeChoice(moveKey),
                speech: { type: "boolean", probability: 0.1 },
                ...("silence" in request.questions ? { silence: { type: "boolean", probability: 0.1 } } : {}),
              },
            };
          }
        }

        return {
          model: "offline-rule",
          answers: {
            action: makeChoice("none"),
            speech: { type: "boolean", probability: 0.95 },
            ...("silence" in request.questions ? { silence: { type: "boolean", probability: 0.05 } } : {}),
          },
        };
      }

      // Step 2: choice parameter extraction (`p0`, `p1`, ...)
      const answers: Record<string, { type: "choice"; choice: string; confidence: number; probabilities: Record<string, number> }> = {};
      for (const [qName, q] of Object.entries(request.questions)) {
        if (q.type !== "choice") continue;
        const entries = Object.entries(q.criteria);
        const matched = entries.find(([k, label]) =>
          k !== "unknown" &&
          (input.includes(label) ||
            (label.includes("雪乃") && input.includes("雪乃")) ||
            (label.includes("结衣") && input.includes("结衣"))),
        );
        const chosen = matched ? matched[0] : "unknown";
        const others = entries.length - 1;
        const rest = others > 0 ? 0.05 / others : 0;
        answers[qName] = {
          type: "choice",
          choice: chosen,
          confidence: 0.95,
          probabilities: Object.fromEntries(entries.map(([k]) => [k, k === chosen ? (others > 0 ? 0.95 : 1) : rest])),
        };
      }
      return { model: "offline-rule", answers };
    }),
    config: null,
  };
  return oregairuClub(decision, interpreter, wspPack);
}
