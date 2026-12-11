import type { Json, WorldProfile } from "../sdk/index.ts";
import { STORY_OUTCOMES_V1 } from "../sdk/services/story-lifecycle.ts";
import type { StoryNode } from "../sdk/services/story.ts";
import { agentDialogue, SPEECH_CAPABILITY } from "../plugins/dialogue-agent/index.ts";
import { DIALOGUE_EVIDENCE_PROJECTOR, dialogueEvidence } from "../plugins/evidence-dialogue/index.ts";
import { evidenceStore } from "../plugins/evidence/index.ts";
import { RECORDED_METADATA_V1, recordedMetadata } from "../plugins/evidence/recorded-metadata.ts";
import { navigation } from "../plugins/navigation/index.ts";
import { LOCATION_STORY_CONDITION, storyLocationConditions } from "../plugins/navigation/story-conditions.ts";
import { OPENING_STORY_FACTS, openingStoryFacts } from "../plugins/opening/story-facts.ts";
import { SCHOOL_SUPPORT_ACTIONS, SCHOOL_SUPPORT_FACTS, schoolSupport } from "../plugins/school-support/index.ts";
import { SCHOOL_SUPPORT_OPPORTUNITY, schoolSupportOpportunity } from "../plugins/school-support/opportunity.ts";
import { storyLifecycle } from "../plugins/story/lifecycle.ts";
import { turnCoordinator } from "../plugins/turn-coordinator/index.ts";
import { activityClockWorld } from "./activity-clock-campus.ts";
import { declaredActionWorld } from "./declared-action-campus.ts";
import { eventEvidenceWorld } from "./event-evidence-campus.ts";
import { withGm } from "./gm-campus.ts";
import { withWorldOpening } from "./opening-world.ts";
import { withWorldSchedule } from "./scheduled-campus.ts";
import { groupSettledWorld } from "./settled-campus.ts";
import { withUnifiedStory, withWorldStory } from "./story-world.ts";

type Entry = WorldProfile["plugins"][number];
type Start = "primary" | "high-school-known" | "high-school-unconfirmed";
const node = "primary-school-exclusion";
const start = "2011-05-16T15:20:00";
const deadline = "2011-05-16T16:00:00";
const meetingOpens = "2011-05-16T15:40:00";
const scene = "走廊";
const office = "办公室";
const student = "雪之下雪乃";
const teacher = "值日老师";
const history = { service: OPENING_STORY_FACTS, id: "primary-exclusion-record" } as const;
const teacherResult = "teacher-accepted";
const actors = [student, teacher];
const sources = [{ service: DIALOGUE_EVIDENCE_PROJECTOR, eventType: "talk.spoke" }];
const capabilities = [SPEECH_CAPABILITY];

export function unifiedOregairuSchool(decision: Entry, interpreter: Entry, opening: Start): WorldProfile {
  return withUnifiedStory(oregairuSchool(decision, interpreter, opening));
}

const catalog: readonly StoryNode[] = [
  { id: node, opens: start, closes: deadline, history },
  { id: "teacher-follow-up", opens: meetingOpens,
    requires: [{ service: STORY_OUTCOMES_V1, id: `${node}-${teacherResult}` }],
    completion: { service: SCHOOL_SUPPORT_FACTS, id: `${node}-meeting-held` } },
];

function openingConfig(known: boolean): Json {
  const historyGrant = { actor: student, text: "小学时你经历过同学的排挤。", fields: [] };
  return {
    title: "校园开局",
    fields: [
      { id: "name", label: "姓名", kind: "text", maxLength: 24 },
      { id: "relationship", label: "与雪之下的关系", kind: "choice", options: [
        { id: "childhood-friend", label: "青梅竹马" }, { id: "classmate", label: "同学" },
      ] },
    ],
    actors,
    starts: [
      { when: { relationship: "childhood-friend" }, location: "教室",
        grants: [{ actor: student, text: "你与这位同学从小就认识。", fields: ["name"] }, ...(known ? [historyGrant] : [])] },
      { when: { relationship: "classmate" }, location: "教室", grants: known ? [historyGrant] : [] },
    ],
  };
}

/** Optional experimental content. Dates and actions are adaptation settings. */
export function oregairuSchool(decision: Entry, interpreter: Entry, opening: Start): WorldProfile {
  const worldId = `oregairu-school-${opening}`;
  const known = opening === "high-school-known";
  const date = opening === "primary" ? "2011-05-16" : "2016-05-16";
  const seed: WorldProfile = { id: worldId, plugins: [
    { module: navigation, config: { start: "教室", locations: { 教室: [scene], [scene]: ["教室", office], [office]: [scene] } } },
    { module: agentDialogue, config: { characters: {
      [student]: { location: scene, profile: "重视事实和自己的决定。", reply: "请先告诉我你看到了什么。" },
      [teacher]: { location: office, profile: "听取陈述后核对当事人的实际情况。", reply: "我会先核对相关情况。" },
    } } },
    { module: dialogueEvidence, config: null },
    { module: evidenceStore(sources), config: { sources: sources.map(source => ({ ...source })) } },
    decision,
    { module: turnCoordinator(capabilities), config: { capabilities } },
  ] };
  const timed = groupSettledWorld(seed, { 教室: { [scene]: 30 }, [scene]: { 教室: 30, [office]: 45 }, [office]: { [scene]: 45 } }, date, 15 * 3600);
  const evidence = eventEvidenceWorld(timed, [{
    module: { module: recordedMetadata, config: null },
    bindings: [{ eventType: "school-support.noticed", service: RECORDED_METADATA_V1 }],
  }]);
  const scheduled = withWorldSchedule(activityClockWorld(evidence), { notices: [], trips: [] });
  const opened = withWorldOpening(scheduled, openingConfig(known));
  const managed = declaredActionWorld({ ...opened, plugins: [...opened.plugins,
    interpreter,
    { module: schoolSupport, config: { node, student, teacher, scene, office, deadline, meetingOpens,
      observation: "值日名单被重新贴了出来，雪之下原来负责的一栏已被划掉。" } },
    { module: storyLocationConditions, config: { "school-corridor": scene } },
    { module: openingStoryFacts, config: known ? { [history.id]: { at: start } } : {} },
    { module: storyLifecycle(LOCATION_STORY_CONDITION), config: { readiness: LOCATION_STORY_CONDITION, nodes: [{
      id: node, deadline, attempts: 1, condition: "school-corridor",
      effects: [
        { event: "school-support.noticed", entity: node, effect: "activate" },
        { event: "school-support.report-accepted", entity: node, effect: "resolve", results: { [teacherResult]: "老师受理了核实请求" } },
        { event: "school-support.accompanied", entity: node, effect: "resolve", results: { "private-support": "玩家陪雪之下核对了值日名单" } },
      ],
    }] } },
  ] }, [SCHOOL_SUPPORT_ACTIONS]);
  const story = withWorldStory(managed, catalog, [OPENING_STORY_FACTS, STORY_OUTCOMES_V1, SCHOOL_SUPPORT_FACTS]);
  return { ...withGm({ ...story, plugins: [...story.plugins,
    { module: schoolSupportOpportunity, config: { node, scene } },
  ] }, [SCHOOL_SUPPORT_OPPORTUNITY]), id: worldId };
}
