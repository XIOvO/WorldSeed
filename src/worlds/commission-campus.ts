import { object, type Json, type WorldProfile } from "../sdk/index.ts";
import { COMMISSION_ACTIONS_V1, COMMISSION_FACTS_V1, COMMISSION_OPPORTUNITY_V1 } from "../sdk/services/commission.ts";
import { COMMISSION_READY_V1, STORY_OUTCOMES_V1 } from "../sdk/services/story-lifecycle.ts";
import { commission, lifecycleCommission } from "../plugins/commission/index.ts";
import { storyCommissionOpportunity } from "../plugins/commission/opportunity.ts";
import { lifecycleCommissionOpportunity } from "../plugins/commission/lifecycle-opportunity.ts";
import { storyLifecycle } from "../plugins/story/lifecycle.ts";
import { recordedMetadata, RECORDED_METADATA_V1 } from "../plugins/evidence/recorded-metadata.ts";
import { activityClockWorld } from "./activity-clock-campus.ts";
import { declaredActionWorld, withContinuousGroupDialogue } from "./declared-action-campus.ts";
import { eventConsumerWorld } from "./event-consumer-campus.ts";
import { eventEvidenceWorld } from "./event-evidence-campus.ts";
import { evidenceCampus } from "./evidence-campus.ts";
import { boundedCognitionCampus } from "./identity-campus.ts";
import { withGm } from "./gm-campus.ts";
import { campusOpeningConfig, withWorldOpening } from "./opening-world.ts";
import { withScheduledEvidence, withWorldSchedule } from "./scheduled-campus.ts";
import { groupSettledWorld } from "./settled-campus.ts";
import { withStoryFlags, withStoryRules, withUnifiedStory, withWorldStory } from "./story-world.ts";

type Entry = WorldProfile["plugins"][number];
type MemoryProviders = { generator: Entry; reviewer: Entry; auditor: Entry };
const day = "2025-04-08";
const node = "reading-list-request";
const task = "reading-list";
const registrationFlag = "registration-open";
const registrationNotice = "reading-list-registration";
const closes = `${day}T16:00:00`;

export function commissionCampus(decision: Entry, interpreter: Entry): WorldProfile {
  return createCampus(decision, interpreter);
}

export function lifecycleCommissionCampus(decision: Entry, interpreter: Entry, id = node): WorldProfile {
  return createCampus(decision, interpreter, lifecycleSettings(id));
}

export function unifiedCommissionCampus(decision: Entry, interpreter: Entry, id = node): WorldProfile {
  return withUnifiedStory(lifecycleCommissionCampus(decision, interpreter, id));
}

export function flaggedCommissionCampus(decision: Entry, interpreter: Entry, id = node): WorldProfile {
  return withUnifiedStory(createCampus(decision, interpreter, lifecycleSettings(id), true));
}

export function flaggedCommissionMemoryCampus(decision: Entry, interpreter: Entry, memory: MemoryProviders): WorldProfile {
  return withUnifiedStory(createCampus(decision, interpreter, lifecycleSettings(node), true, memory));
}

export function scheduledCommissionMemoryCampus(decision: Entry, interpreter: Entry, memory: MemoryProviders): WorldProfile {
  const base = flaggedCommissionMemoryCampus(decision, interpreter, memory);
  const plugins = base.plugins.map(entry => entry.module.id === "world-schedule" ? {
    ...entry, config: { ...object(entry.config), trips: [{
      id: "reading-list-overnight-trip", actor: "同桌", from: "教室", to: "图书馆", at: 86_390,
    }] },
  } : entry);
  return withScheduledEvidence({ ...base, plugins });
}

export function continuousCommissionMemoryCampus(decision: Entry, interpreter: Entry, memory: MemoryProviders): WorldProfile {
  return withContinuousGroupDialogue(scheduledCommissionMemoryCampus(decision, interpreter, memory));
}

function lifecycleSettings(id: string) {
  return { id, closes: "2025-04-10T16:00:00", retryAt: "2025-04-09T09:10:00" };
}

function createCampus(
  decision: Entry, interpreter: Entry, lifecycle?: ReturnType<typeof lifecycleSettings>,
  gated = false, memory?: MemoryProviders,
): WorldProfile {
  const base = memory ? boundedCognitionCampus(decision, memory.generator, memory.reviewer, memory.auditor)
    : evidenceCampus(decision);
  const settled = groupSettledWorld(base, { 教室: { 图书馆: 30 }, 图书馆: { 教室: 40 } }, day);
  const evidence = eventEvidenceWorld(settled, [{
    module: { module: recordedMetadata, config: null },
    bindings: [{ eventType: "commission.received", service: RECORDED_METADATA_V1 }],
  }]);
  const notices = gated ? [
    { id: "reading-room", title: "阅览室开放", at: 9 * 3600 + 10 * 60 },
    { id: registrationNotice, title: "读书会报名开放", at: 9 * 3600 + 15 * 60 },
  ] : [];
  const maintained = memory ? eventConsumerWorld(evidence, memory.generator, memory.reviewer, memory.auditor) : evidence;
  const timed = withWorldSchedule(activityClockWorld(maintained), { trips: [], notices });
  const opened = withWorldOpening(timed, campusOpeningConfig);
  const playable = declaredActionWorld({ ...opened, plugins: [...opened.plugins, interpreter, {
    module: lifecycle ? lifecycleCommission : commission, config: { id: task, title: "整理读书会报名表", requester: "班长", member: "同桌",
      board: "教室", work: "图书馆", profile: "你是负责整理校园活动的班长。",
      motive: "读书会报名表尚未整理，你在教室遇到了一位可以代收委托的同学",
      ...(lifecycle ? { closes: lifecycle.closes } : {}) },
  }] }, [COMMISSION_ACTIONS_V1]);
  if (lifecycle) {
    const { id, closes, retryAt } = lifecycle;
    const settings: Json = { readiness: COMMISSION_READY_V1, nodes: [{
      id, deadline: closes, attempts: 2, condition: task,
      effects: [
        { event: "commission.received", entity: task, effect: "activate" },
        { event: "commission.offer-waited", entity: task, effect: "wait" },
        { event: "commission.deferred", entity: task, effect: "defer" },
        { event: "commission.fulfilled-elsewhere", entity: task, effect: "invalidate", results: { "already-completed": "报名表已由其他人整理" } },
        { event: "commission.declined", entity: task, effect: "invalidate", results: { "request-withdrawn": "委托人已撤回请求" } },
        { event: "commission.completed", entity: task, effect: "resolve", results: {
          "paper-form-completed": "纸质报名表已整理交付", "online-form-adopted": "读书会已采用在线表单",
        } },
      ],
    }] };
    const catalog = [
      { id, opens: `${day}T09:10:00`, closes },
      { id: "reading-list-online-review", opens: `${day}T09:10:00`,
        requires: [{ service: STORY_OUTCOMES_V1, id: `${id}-online-form-adopted` }] },
      { id: "reading-list-paper-archive", opens: `${day}T09:10:00`,
        requires: [{ service: STORY_OUTCOMES_V1, id: `${id}-paper-form-completed` }] },
    ] as const;
    const facts = [STORY_OUTCOMES_V1] as const;
    const base = gated ? withStoryFlags(playable, [{ id: registrationFlag, kind: "boolean", initial: false }], [
      { event: "schedule.opened", where: { id: `notice:${registrationNotice}` }, flag: registrationFlag, value: true },
    ]) : playable;
    const managed = { ...base, plugins: [...base.plugins, { module: storyLifecycle(COMMISSION_READY_V1), config: settings }] };
    const story = gated
      ? withStoryRules(managed, catalog.map(entry => entry.id === id
        ? { ...entry, when: { flag: registrationFlag, equals: true } }
        : entry), { flags: true }, facts)
      : withWorldStory(managed, catalog, facts);
    const worldId = gated ? "commission-registration-flag-campus" : "commission-lifecycle-campus";
    return withGm({ ...story, id: memory ? `${worldId}-memory` : worldId, plugins: [...story.plugins, {
      module: lifecycleCommissionOpportunity, config: { node: id, retryAt },
    }] }, [COMMISSION_OPPORTUNITY_V1]);
  }
  const story = withWorldStory(playable, [{
    id: node, opens: `${day}T09:10:00`, closes,
    completion: { service: COMMISSION_FACTS_V1, id: task },
  }], [COMMISSION_FACTS_V1]);
  return withGm({ ...story, id: "commission-campus", plugins: [...story.plugins, {
    module: storyCommissionOpportunity, config: { node, closes },
  }] }, [COMMISSION_OPPORTUNITY_V1]);
}
