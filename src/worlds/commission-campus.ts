import type { WorldProfile } from "../sdk/index.ts";
import { COMMISSION_ACTIONS_V1, COMMISSION_FACTS_V1, COMMISSION_OPPORTUNITY_V1 } from "../sdk/services/commission.ts";
import { commission } from "../plugins/commission/index.ts";
import { storyCommissionOpportunity } from "../plugins/commission/opportunity.ts";
import { recordedMetadata, RECORDED_METADATA_V1 } from "../plugins/evidence/recorded-metadata.ts";
import { activityClockWorld } from "./activity-clock-campus.ts";
import { declaredActionWorld } from "./declared-action-campus.ts";
import { eventEvidenceWorld } from "./event-evidence-campus.ts";
import { evidenceCampus } from "./evidence-campus.ts";
import { withGm } from "./gm-campus.ts";
import { campusOpeningConfig, withWorldOpening } from "./opening-world.ts";
import { withWorldSchedule } from "./scheduled-campus.ts";
import { groupSettledWorld } from "./settled-campus.ts";
import { withWorldStory } from "./story-world.ts";

type Entry = WorldProfile["plugins"][number];
const day = "2025-04-08";
const node = "reading-list-request";
const task = "reading-list";
const closes = `${day}T16:00:00`;

export function commissionCampus(decision: Entry, interpreter: Entry): WorldProfile {
  const settled = groupSettledWorld(evidenceCampus(decision), { 教室: { 图书馆: 30 }, 图书馆: { 教室: 40 } }, day);
  const evidence = eventEvidenceWorld(settled, [{
    module: { module: recordedMetadata, config: null },
    bindings: [{ eventType: "commission.received", service: RECORDED_METADATA_V1 }],
  }]);
  const timed = withWorldSchedule(activityClockWorld(evidence), { trips: [], notices: [] });
  const opened = withWorldOpening(timed, campusOpeningConfig);
  const playable = declaredActionWorld({ ...opened, plugins: [...opened.plugins, interpreter, {
    module: commission, config: { id: task, title: "整理读书会报名表", requester: "班长", member: "同桌",
      board: "教室", work: "图书馆", profile: "你是负责整理校园活动的班长。",
      motive: "读书会报名表尚未整理，你在教室遇到了一位可以代收委托的同学" },
  }] }, [COMMISSION_ACTIONS_V1]);
  const story = withWorldStory(playable, [{
    id: node, opens: `${day}T09:10:00`, closes,
    completion: { service: COMMISSION_FACTS_V1, id: task },
  }], [COMMISSION_FACTS_V1]);
  return withGm({ ...story, id: "commission-campus", plugins: [...story.plugins, {
    module: storyCommissionOpportunity, config: { node, closes },
  }] }, [COMMISSION_OPPORTUNITY_V1]);
}
