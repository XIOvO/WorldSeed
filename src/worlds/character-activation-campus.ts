import { object, type Json, type WorldProfile } from "../sdk/index.ts";
import { activationEventCif, eventIdentityCif } from "../plugins/character-cif/evolution.ts";
import { characterActivationMaterials, ruleCharacterInitializer } from "../plugins/character-initializer/index.ts";
import { OPENING_STORY_FACTS, openingStoryFacts } from "../plugins/opening/story-facts.ts";
import { activityClockWorld } from "./activity-clock-campus.ts";
import { declaredActionWorld } from "./declared-action-campus.ts";
import { eventConsumerWorld } from "./event-consumer-campus.ts";
import { eventEvidenceWorld } from "./event-evidence-campus.ts";
import { boundedCognitionCampus } from "./identity-campus.ts";
import { withWorldOpening } from "./opening-world.ts";
import { groupSettledWorld } from "./settled-campus.ts";

type Entry = WorldProfile["plugins"][number];
const classmate = "同桌";

const opening: Json = {
  title: "校园报到",
  fields: [
    { id: "name", label: "姓名", kind: "text", maxLength: 24 },
    { id: "relationship", label: "和同桌的关系", kind: "choice", options: [
      { id: "old-friend", label: "旧识" }, { id: "new-student", label: "初次见面" },
    ] },
    { id: "private-note", label: "留给班长的报到备注", kind: "text", maxLength: 100 },
  ],
  actors: [classmate, "班长"],
  starts: [
    { when: { relationship: "old-friend" }, location: "教室", grants: [
      { actor: classmate, text: "我和这位同学以前认识。", fields: ["name"] },
      { actor: "班长", text: "这是报到表里的私下备注。", fields: ["private-note"] },
    ] },
    { when: { relationship: "new-student" }, location: "教室", grants: [
      { actor: classmate, text: "这是我第一次见到来报到的新同学。", fields: [] },
      { actor: "班长", text: "这是报到表里的私下备注。", fields: ["private-note"] },
    ] },
  ],
};

const lore: Json = { rows: [
  { id: "book-fair", actorId: classmate, kind: "fact", availableFrom: "2025-04-08T08:00:00",
    ref: { service: OPENING_STORY_FACTS, id: "book-fair" }, text: "上学期我和这位同学一起整理过旧书义卖的书箱。" },
] };

export function characterActivationCampus(
  decision: Entry, interpreter: Entry, generator: Entry, reviewer: Entry, auditor: Entry,
  initializer: Entry = { module: ruleCharacterInitializer, config: null },
): WorldProfile {
  const campus = boundedCognitionCampus(decision, generator, reviewer, auditor);
  const durations = { 教室: { 图书馆: 30 }, 图书馆: { 教室: 40 } };
  const settled = activityClockWorld(groupSettledWorld(campus, durations));
  const events = eventConsumerWorld(eventEvidenceWorld(settled), generator, reviewer, auditor);
  const opened = withWorldOpening(events, opening, true);
  const plugins = opened.plugins.flatMap((entry): Entry[] => entry.module === eventIdentityCif ? [
    { module: openingStoryFacts, config: {
      "book-fair": { at: "2025-03-21T15:30:00", when: { relationship: "old-friend" } },
    } },
    { module: characterActivationMaterials([OPENING_STORY_FACTS]), config: lore },
    initializer,
    { module: activationEventCif, config: { ...object(entry.config), deferredActors: [classmate] } },
  ] : [entry]);
  return declaredActionWorld({ id: "character-activation-campus", plugins: [...plugins, interpreter] });
}
