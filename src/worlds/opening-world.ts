import { object, type Json, type WorldProfile } from "../sdk/index.ts";
import { OPENING_CONTEXT_V1, OPENING_NAVIGATION_V1 } from "../sdk/services/opening.ts";
import { TRANSCRIPT_CONTEXT_V1 } from "../sdk/services/dialogue-transcript.ts";
import type { ContextSourceBinding } from "../sdk/services/context.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import { navigation, openingNavigation } from "../plugins/navigation/index.ts";
import {
  activityNavigation, independentActivityNavigation, openingActivityNavigation, openingIndependentActivityNavigation,
} from "../plugins/navigation/timed.ts";
import { worldOpening, worldOpeningWithGrants, worldOpeningWithRelationships, worldOpeningWithProfile } from "../plugins/opening/index.ts";
import { activityClock } from "../plugins/world-clock/index.ts";
import { agentCampus } from "./agent-campus.ts";
import { village } from "./profiles.ts";

export function withWorldOpening<T extends WorldProfile>(
  base: T, config: Json, exposeGrants = false,
): Omit<T, keyof WorldProfile> & WorldProfile {
  const settings = config && typeof config === "object" && !Array.isArray(config) ? config : {};
  const opening = settings.playerProfile === true ? worldOpeningWithProfile :
    Object.hasOwn(settings, "relationships") ? worldOpeningWithRelationships : exposeGrants ? worldOpeningWithGrants : worldOpening;
  const navigator = base.plugins.find(entry => entry.module.id === "navigation");
  if (!navigator) throw Error("opening_navigation_missing");
  const original = navigator.module;
  const replacement = original === navigation ? openingNavigation
    : original === activityNavigation ? openingActivityNavigation
    : original === independentActivityNavigation ? openingIndependentActivityNavigation : original;
  if (!replacement.provides.includes(OPENING_NAVIGATION_V1)) throw Error("opening_navigation_unsupported");
  const transcript = base.plugins.find(p => p.module.provides.includes(TRANSCRIPT_CONTEXT_V1));
  const ready = transcript && base.plugins.indexOf(transcript) > base.plugins.indexOf(navigator)
    ? transcript : navigator;
  const hasBuilder = base.plugins.some(entry => entry.module.id === "context-builder");
  const source = { service: OPENING_CONTEXT_V1, scope: "actor" } as const;
  const plugins: WorldProfile["plugins"][number][] = [];
  for (const entry of base.plugins) {
    if (entry === navigator) {
      plugins.push({ ...entry, module: replacement }, { module: opening, config });
    } else if (entry.module.id === "context-builder") {
      const settings = object(entry.config);
      const sources = [...settings.sources as unknown as ContextSourceBinding[], source];
      plugins.push({ module: contextBuilder(sources), config: { ...settings, sources: sources.map(binding => ({ ...binding })) } });
    } else {
      plugins.push(entry);
    }
    if (!hasBuilder && entry === ready) {
      const sources: ContextSourceBinding[] = [source];
      if (transcript) sources.push({ service: TRANSCRIPT_CONTEXT_V1, scope: "actor" });
      plugins.push({ module: contextBuilder(sources), config: { sources: sources.map(s => ({...s})) } });
    }
  }
  return { ...base, id: `${base.id}-opening`, plugins };
}

export const campusOpeningConfig: Json = {
  title: "校园报到",
  fields: [
    { id: "name", label: "姓名", kind: "text", maxLength: 24 },
    { id: "class", label: "就读班级", kind: "choice", options: [
      { id: "class-a", label: "二年 A 班" }, { id: "class-b", label: "二年 B 班" },
    ] },
  ],
  actors: ["班长", "同桌", "管理员"],
  starts: [
    { when: { class: "class-a" }, location: "教室", grants: [
      { actor: "班长", text: "你负责接待今天来报到的转学生。", fields: ["name", "class"] },
      { actor: "同桌", text: "你知道今天旁边的座位会有人来。", fields: [] },
    ] },
    { when: { class: "class-b" }, location: "图书馆", grants: [
      { actor: "管理员", text: "学校安排你在图书馆接待新生。", fields: ["name"] },
    ] },
  ],
};

const villageOpeningConfig: Json = {
  title: "初到旅人村",
  fields: [
    { id: "name", label: "姓名", kind: "text", maxLength: 24 },
    { id: "role", label: "来村里的身份", kind: "choice", options: [
      { id: "traveler", label: "过路旅人" }, { id: "artisan", label: "来访工匠" },
    ] },
    { id: "trade", label: "手艺", kind: "choice", visibleWhen: { role: "artisan" }, options: [
      { id: "carpenter", label: "木工" }, { id: "potter", label: "陶工" },
    ] },
  ],
  actors: ["商人", "旅馆老板"],
  starts: [
    { when: { role: "traveler" }, location: "旅馆", grants: [
      { actor: "旅馆老板", text: "这位旅人今天来投宿。", fields: ["name"] },
    ] },
    { when: { role: "artisan" }, location: "广场", grants: [
      { actor: "商人", text: "你知道来访工匠擅长的手艺。", fields: ["trade"] },
    ] },
  ],
};

function startingClock(base: WorldProfile, date: string, secondOfDay: number): WorldProfile {
  return { ...base, plugins: [{ module: activityClock, config: { date, secondOfDay } }, ...base.plugins] };
}

export const openingCampus = withWorldOpening(startingClock(agentCampus, "2025-04-08", 8 * 3600), campusOpeningConfig);
export const lateOpeningCampus = withWorldOpening(startingClock({ ...agentCampus, id: "agent-campus-late" }, "2025-04-08", 10 * 3600), campusOpeningConfig);
export const openingVillage = withWorldOpening(startingClock(village, "2025-08-12", 15 * 3600), villageOpeningConfig);
