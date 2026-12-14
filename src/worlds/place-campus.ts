import type { WorldProfile } from "../sdk/index.ts";
import { CALENDAR_CONTEXT_V1 } from "../sdk/services/calendar.ts";
import { PLACE_CONTEXT_V1 } from "../sdk/services/places.ts";
import { speechDuration } from "../plugins/speech-duration/index.ts";
import { activityClock } from "../plugins/world-clock/index.ts";
import { calendar, type CalendarConfig } from "../plugins/calendar/index.ts";
import { calendarContext } from "../plugins/calendar-context/index.ts";
import { places, type PlaceConfig } from "../plugins/places/index.ts";
import { placeNavigation } from "../plugins/navigation/timed.ts";
import { placeContext } from "../plugins/place-context/index.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import { timedAgentDialogue, SPEECH_CAPABILITY } from "../plugins/dialogue-agent/index.ts";
import { ruleAgent } from "../plugins/agent-rule/index.ts";
import { decisionAdapter } from "../plugins/decision-v1-adapter/index.ts";
import { turnCoordinator } from "../plugins/turn-coordinator/index.ts";
import { campusCalendar } from "./calendar-campus.ts";

const dates: CalendarConfig = {
  ...campusCalendar,
  exceptions: campusCalendar.exceptions.map(e => e.date === "2025-09-20"
    ? { ...e, flags: { ...e.flags, festival: true } } : e),
};

export const campusPlaces: PlaceConfig = {
  templates: {
    public: { zone: "校外", description: "校门旁立着公告栏。", hours: "00:00-24:00" },
    passage: { zone: "特别教学楼", description: "走廊尽头的窗户朝向操场。", requires: "schoolOpen", hours: "07:00-19:00" },
    club: { zone: "特别教学楼", description: "桌椅沿墙摆放。", requires: "schoolOpen",
      hours: "15:30-18:00", special: { flag: "festival", hours: "09:00-16:00" } },
    library: { zone: "主楼", description: "还书台旁是一排靠窗的座位。", requires: "schoolOpen", hours: "08:30-17:00" },
  },
  places: {
    校门口: { template: "public" },
    走廊: { template: "passage", exitTo: "校门口" },
    侍奉部活动室: { template: "club", exitTo: "走廊", description: "窗边的小桌上摆着茶具，旁边是两把折椅。" },
    美术部活动室: { template: "club", exitTo: "走廊", hours: "16:00-18:00", description: "窗台上并排搁着几块调色板。" },
    图书馆: { template: "library", exitTo: "走廊" },
  },
};

const durations = {
  校门口: { 走廊: 180 },
  走廊: { 校门口: 180, 侍奉部活动室: 60, 美术部活动室: 90, 图书馆: 120 },
  侍奉部活动室: { 走廊: 60 },
  美术部活动室: { 走廊: 90 },
  图书馆: { 走廊: 120 },
};
const locations = Object.fromEntries(Object.entries(durations).map(([key, edges]) => [key, Object.keys(edges)]));
const characters = {
  同桌: { location: "走廊", profile: "热心的同班同学", reply: "可以看看门口的开放时间。" },
  管理员: { location: "图书馆", profile: "安静的管理员", reply: "需要帮忙找书吗？" },
};
const positions = Object.fromEntries(Object.entries(characters).map(([key, c]) => [key, c.location]));
const replies = Object.fromEntries(Object.entries(characters).map(([key, c]) => [key, c.reply]));
const sources = [{ service: CALENDAR_CONTEXT_V1, scope: "public" as const }, { service: PLACE_CONTEXT_V1, scope: "actor" as const }];
const capabilities = [SPEECH_CAPABILITY];

export const placeCampus: WorldProfile = { id: "place-campus", plugins: [
  { module: speechDuration, config: { charactersPerMinute: 300 } },
  { module: activityClock, config: { date: "2025-09-19", secondOfDay: 9 * 3600 } },
  { module: calendar, config: dates },
  { module: calendarContext, config: null },
  { module: places, config: campusPlaces },
  { module: placeNavigation, config: { start: "走廊", locations, durations, positions } },
  { module: placeContext, config: null },
  { module: contextBuilder(sources), config: { sources } },
  { module: timedAgentDialogue, config: { characters } },
  { module: ruleAgent, config: { replies } },
  { module: decisionAdapter, config: null },
  { module: turnCoordinator(capabilities), config: { capabilities } },
] };
