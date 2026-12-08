import { object, type WorldProfile } from "../sdk/index.ts";
import { EVENT_TIME_V1 } from "../sdk/services/evidence-events.ts";
import { campusCommission, campusContact, campusEncounter, COMMISSION, CONTACT, ENCOUNTER } from "../plugins/campus-opportunities/index.ts";
import { RECORDED_METADATA_V1, recordedMetadata } from "../plugins/evidence/recorded-metadata.ts";
import { gmPlugin } from "../plugins/gm/index.ts";
import { activityClockWorld } from "./activity-clock-campus.ts";
import { declaredActionWorld } from "./declared-action-campus.ts";
import { eventEvidenceWorld } from "./event-evidence-campus.ts";
import { groupSettledWorld } from "./settled-campus.ts";

type Entry = WorldProfile["plugins"][number];
const at = (hour: number) => hour * 3600;

export function withGm(base: WorldProfile, providers: readonly string[]): WorldProfile {
  const clock = base.plugins.find(p => p.module.id === "day-clock");
  if (!clock || !base.plugins.some(p => p.module.provides.includes(EVENT_TIME_V1))) throw Error("gm_profile_clock_missing");
  const initialSecond = object(clock.config).secondOfDay;
  return { id: `${base.id}-gm`, plugins: [...base.plugins, { module: gmPlugin(providers), config: { initialSecond, providers: [...providers] } }] };
}

/** Shaped for the existing original campus, optionally with the event consumers installed by the caller. */
export function gmCampus(base: WorldProfile, typed: Entry): WorldProfile {
  const locations = { "教室": ["图书馆", "住处"], "图书馆": ["教室"], "住处": ["教室"] };
  const durations = { "教室": { "图书馆": 30, "住处": 60 }, "图书馆": { "教室": 40 }, "住处": { "教室": 60 } };
  const mapped = { ...base, plugins: base.plugins.map(p => p.module.id === "navigation" ? { ...p, config: { ...object(p.config), locations } } : p) };
  const settled = groupSettledWorld(mapped, durations, "2025-04-08", at(8));
  const events = eventEvidenceWorld(settled, [{ module: { module: recordedMetadata, config: null }, bindings:
    ["encounter.met", "commission.received", "message.sent"].map(eventType => ({ eventType, service: RECORDED_METADATA_V1 })) }]);
  const active = activityClockWorld(events);
  const declared = declaredActionWorld({ ...active, plugins: [...active.plugins, typed] });
  const modules: Entry[] = [
    { module: campusEncounter, config: { location: "图书馆", actor: "管理员", opens: at(8), expires: at(10) } },
    { module: campusCommission, config: { location: "教室", requester: "班长", member: "同桌", title: "整理校园读书会报名表", opens: at(16), expires: at(18) } },
    { module: campusContact, config: { actor: "同桌", home: "住处", profile: "热心，喜欢读书，也会给朋友留出空间。", reason: "你想问对方明早是否愿意一起去图书馆", hasContact: true, opens: at(19), expires: at(22) } },
  ];
  return withGm({ ...declared, plugins: [...declared.plugins, ...modules] }, [ENCOUNTER, COMMISSION, CONTACT]);
}
