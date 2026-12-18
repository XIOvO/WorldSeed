import type { Json, PluginModule, WorldProfile } from "../src/sdk/index.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import { CONTEXT_V1, type ContextV1 } from "../src/sdk/services/context.ts";
import { COGNITION_REVIEW_V3, IDENTITY_AUDIT_V2 } from "../src/sdk/services/identity-batch.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { cognitionMath } from "../src/plugins/cognition-math/index.ts";
import { japaneseCognitionRetrieval } from "../src/plugins/cognition-retrieval/index.ts";
import { boundedIdentityCif } from "../src/plugins/character-cif/evolution.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { evidenceCampus } from "../src/worlds/evidence-campus.ts";
import { groupSettledWorld } from "../src/worlds/settled-campus.ts";
import type { CanonScene } from "../src/adapters/canon/runtime.ts";
import type { openPlayerWorld } from "../src/adapters/player-world.ts";

export function harness(world: string, actor: string, requester: string, event: string, setting: string,
  roster = [actor], third = "other") {
  const prompts: string[] = [];
  const offers: string[] = [];
  const choice = { decline: false };
  const decision: PluginModule = { id:"local-decision", version:"1", inject:[CONTEXT_V1], provides:[DECISION_V1],
    apply(ctx) {
      const context = ctx.get(CONTEXT_V1) as ContextV1;
      ctx.provide(DECISION_V1, { async decide(observation, options) {
        if (options.some(o=>o.id==="commission.propose.v1")) {
          offers.push(context.build(observation, options).prompt);
          return { capability:choice.decline?"commission.decline.v1":"commission.propose.v1",
            args:{text:choice.decline?"private-reason":"actual-request"} };
        }
        prompts.push(context.build(observation, options).prompt);
        return { capability:"dialogue.speak.v1", args:{text:"了解。"} };
      } } satisfies DecisionV1);
    } };
  const offline: PluginModule = {id:"no-overnight", version:"1", inject:[], provides:[COGNITION_REVIEW_V3,IDENTITY_AUDIT_V2],
    apply(ctx) { for (const key of [COGNITION_REVIEW_V3,IDENTITY_AUDIT_V2]) ctx.provide(key, { async assess(){throw Error("unexpected_day");} }); }};
  const campus = evidenceCampus({module:decision,config:null});
  const people = Object.fromEntries([actor,requester,third].map(id=>[id,{location:"room",profile:"local",reply:"OK"}]));
  const plugins: WorldProfile["plugins"][number][] = [];
  // Bounded CIF consumes evidence; place its providers ahead of that consumer.
  const archive = campus.plugins.filter(p => p.module.id.startsWith("evidence"));
  for (const p of [...archive, ...campus.plugins.filter(p => !archive.includes(p))]) {
    if (p.module.id==="character-cif") {
      plugins.push({module:offline,config:null},{module:cognitionMath,config:null},{module:japaneseCognitionRetrieval,config:null},
        {module:boundedIdentityCif,config:{policies:[],identityPolicies:[],actors:roster.map(actorId=>({actorId,
          sources:[{id:"seed",kind:"authored-baseline"}], entries:[{id:"self",version:1,kind:"identity",section:"self-model",sourceIds:["seed"],text:"base"}]}))}});
    } else if (p.module.id==="navigation") plugins.push({...p,config:{start:"hall",locations:{hall:["room"],room:["hall"]}}});
    else if (p.module.id==="dialogue-agent") plugins.push({...p,config:{characters:people}});
    else plugins.push(p);
  }
  plugins.push({module:mockTypedDecision(()=>{throw Error("explicit_only");}),config:null});
  const timed=groupSettledWorld({id:world,plugins},{hall:{room:30},room:{hall:30}});
  const base={...timed,id:world};
  const opening:Json={title:"Arrival",fields:[{id:"name",label:"Name",kind:"text",maxLength:24}],
    actors:[actor,requester,third],starts:[{when:{},location:"hall",grants:[]}]};
  const scene:CanonScene={opening,settings:[setting],offer:{event,node:"first-visit",task:"welcome",title:"Optional help",
    work:"hall",requester,profile:"requester",motive:"Ask if someone can show a visitor around",
    opens:"2025-04-08T16:00:00",closes:"2025-04-08T16:10:00"}};
  return {base,scene,prompts,offers,choice};
}
type Game=Awaited<ReturnType<typeof openPlayerWorld>>;
export async function arrive(game:Game) {
  await game.explicit({id:"navigation.move",args:{destination:"room"}});
  await game.explicit({id:"time.continue",args:{}});
  return game.catchUp();
}
export const received=(game:Game,actor:string)=>game.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read(actor)
  .filter(row=>row.sourceType==="commission.received").length;
