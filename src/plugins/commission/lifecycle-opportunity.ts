import { object, string, type PluginModule } from "../../sdk/index.ts";
import { COMMISSION_BRIEF_V1, COMMISSION_OPPORTUNITY_V1, COMMISSION_RESOLVE, type CommissionBriefV1 } from "../../sdk/services/commission.ts";
import type { OpportunityProviderV1 } from "../../sdk/services/gm.ts";
import { parseStoryTime } from "../../sdk/services/story.ts";
import { STORY_LIFECYCLE_V1, STORY_OFFER_READY, type StoryLifecycleV1 } from "../../sdk/services/story-lifecycle.ts";
import { DECISION_V1, validateChoice, type ActionDescriptor, type DecisionV1 } from "../../sdk/services/turn.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";
import { UNIFIED_STORY_OFFER_READY } from "../../sdk/services/unified-story.ts";

const choices: ActionDescriptor[] = [
  { id: "commission.propose.v1", description: "Ask the club for help now.", fields: [{ name: "text", description: "Request to the member", maxLength: 400 }] },
  { id: "commission.decline.v1", description: "Withdraw the request.", fields: [{ name: "text", description: "Private reason to withdraw", maxLength: 400 }] },
];
const postpone: ActionDescriptor = { id: "commission.defer.v1", description: "Postpone asking until the next scheduled opportunity.", fields: [
  { name: "text", description: "Private reason to postpone", maxLength: 400 },
] };

export const lifecycleCommissionOpportunity: PluginModule = {
  id: "story-commission-opportunity", version: "1.1.0",
  inject: [STORY_LIFECYCLE_V1, COMMISSION_BRIEF_V1, DECISION_V1, WORLD_CLOCK_V1], provides: [COMMISSION_OPPORTUNITY_V1],
  apply(ctx, config) {
    const settings = object(config), node = string(settings.node), retryAt = string(settings.retryAt);
    const retry = parseStoryTime(retryAt);
    const story = ctx.get(STORY_LIFECYCLE_V1) as StoryLifecycleV1;
    const brief = ctx.get(COMMISSION_BRIEF_V1) as CommissionBriefV1;
    const agent = ctx.get(DECISION_V1) as DecisionV1;
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const nowPoint = () => { const { date, time } = clock.view(); return parseStoryTime(`${date}T${time}`); };
    function current(attempt: unknown) {
      const state = story.status(node);
      return state.offered === true && state.attempt === attempt;
    }
    story.status(node);
    ctx.provide(COMMISSION_OPPORTUNITY_V1, {
      eventTypes: [STORY_OFFER_READY, UNIFIED_STORY_OFFER_READY], command: COMMISSION_RESOLVE,
      collect({ event, now }) {
        const { id, progress, deadline } = object(event.payload);
        if (id !== node) return [];
        const { attempt } = object(progress);
        if (!current(attempt)) return [];
        const expiresAt = parseStoryTime(string(deadline)), point = nowPoint();
        if (point >= expiresAt) return [];
        const canRetry = attempt === 1 && point < retry && retry < expiresAt;
        return [{ id: `${brief.id}:${event.sequence}`, opens: now, expires: now + (expiresAt - point) / 1000,
          scope: "background", priority: 10, payload: { id: brief.id, attempt, deadline, retryAt: canRetry ? retryAt : null } }];
      },
      async decide(opportunity, signal) {
        const { attempt, retryAt } = object(opportunity.payload);
        if (!current(attempt)) return { kind: "decline" };
        if (!brief.canMeet()) return { kind: "complete", candidate: { outcome: "wait", text: null } };
        const allowed = typeof retryAt === "string" && nowPoint() < retry ? [...choices, postpone] : choices;
        const choice = validateChoice(await agent.decide({
          self: { id: brief.requester, profile: brief.profile },
          scene: { location: brief.board, visibleCharacterIds: [brief.requester, brief.member] },
          playerText: `【场景机会，玩家没有发言】${brief.motive}。你可以提出请求、撤回请求，或在有下次机会时延期。`,
          recentPublicDialogue: [],
        }, allowed, signal), allowed);
        const outcome = choice.capability === choices[0].id ? "propose" : choice.capability === postpone.id ? "defer" : "decline";
        return { kind: "complete", candidate: { outcome, text: choice.args.text } };
      },
    } satisfies OpportunityProviderV1);
  },
};
