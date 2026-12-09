import { object, string, type PluginModule } from "../../sdk/index.ts";
import { COMMISSION_BRIEF_V1, COMMISSION_OPPORTUNITY_V1, COMMISSION_RESOLVE, type CommissionBriefV1 } from "../../sdk/services/commission.ts";
import type { OpportunityProviderV1 } from "../../sdk/services/gm.ts";
import { STORY_V1, parseStoryTime, type StoryV1 } from "../../sdk/services/story.ts";
import { DECISION_V1, validateChoice, type ActionDescriptor, type DecisionV1 } from "../../sdk/services/turn.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";

const choices: ActionDescriptor[] = [
  { id: "commission.propose.v1", description: "Ask the club for help.", fields: [{ name: "text", description: "Your request to the member", maxLength: 400 }] },
  { id: "commission.decline.v1", description: "Choose not to ask the club now.", fields: [{ name: "text", description: "Your private reason for declining", maxLength: 400 }] },
];

export const storyCommissionOpportunity: PluginModule = {
  id: "story-commission-opportunity", version: "1.0.0", inject: [STORY_V1, COMMISSION_BRIEF_V1, DECISION_V1, WORLD_CLOCK_V1],
  provides: [COMMISSION_OPPORTUNITY_V1],
  apply(ctx, config) {
    const settings = object(config), node = string(settings.node), closes = parseStoryTime(string(settings.closes));
    const story = ctx.get(STORY_V1) as StoryV1;
    const brief = ctx.get(COMMISSION_BRIEF_V1) as CommissionBriefV1;
    const agent = ctx.get(DECISION_V1) as DecisionV1;
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    // Check the authored binding while mounting, even on a fresh save.
    story.status(node);

    ctx.provide(COMMISSION_OPPORTUNITY_V1, {
      eventTypes: ["story.triggered"],
      command: COMMISSION_RESOLVE,
      collect({ event, now }) {
        const { id, at } = object(object(event.payload).progress);
        if (id !== node || story.status(node)?.phase !== "triggered") return [];
        const view = clock.view(), clockTime = parseStoryTime(`${view.date}T${view.time}`);
        const open = parseStoryTime(string(at));
        const opens = now + (open - clockTime) / 1000, expires = now + (closes - clockTime) / 1000;
        if (opens < 0 || expires <= opens || now >= expires) return [];
        return [{ id: brief.id, opens, expires, scope: "background", priority: 10, payload: { id: brief.id } }];
      },
      async decide(opportunity, signal) {
        if (!brief.canMeet() || clock.view().second >= opportunity.expires) return { kind: "decline" };
        const choice = validateChoice(await agent.decide({
          self: { id: brief.requester, profile: brief.profile },
          scene: { location: brief.board, visibleCharacterIds: [brief.requester, brief.member] },
          playerText: `【场景机会，玩家没有发言】${brief.motive}。你可以提出请求，也可以不提出。`,
          recentPublicDialogue: [],
        }, choices, signal), choices);
        const outcome = choice.capability === choices[0].id ? "propose" : "decline";
        return { kind: "complete", candidate: { outcome, text: choice.args.text } };
      },
    } satisfies OpportunityProviderV1);
  },
};
