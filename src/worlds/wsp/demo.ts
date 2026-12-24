import {openPlayerWorld} from "../../adapters/player-world.ts";
import {mockTypedDecision} from "../../plugins/typed-decision-mock/index.ts";
import {DECISION_V1,type DecisionV1} from "../../sdk/services/turn.ts";
import {STORY_FLAGS_V1,type StoryFlagsV1} from "../../sdk/services/story-rules.ts";
import {UNIFIED_STORY_V1,type UnifiedStoryV1} from "../../sdk/services/unified-story.ts";
import type {Pack} from "./format.ts";
import {campusProfile} from "./campus.ts";

export async function simulate(pack:Pack,mode:"paper"|"online"|"expire"|"decline"="paper",file=":memory:"){
  let calls=0;
  const decide:DecisionV1["decide"]=async ()=>{
    calls++;
    return {capability:mode==="decline"?"commission.decline.v1":"commission.propose.v1",args:{text:"请帮忙"+pack.hooks[0].title+"。"}};
  };
  const profile=campusProfile(pack,{module:{id:"wsp-local-agent",version:"1.0.0",inject:[],provides:[DECISION_V1],
    apply(ctx){ctx.provide(DECISION_V1,{decide});}},config:null},
    {module:mockTypedDecision(()=>{throw Error("explicit only");}),config:null});
  const game=await openPlayerWorld(profile,file);
  const act=(id:string,args:Record<string,string>={})=>game.explicit({id,args});
  const wait=(seconds:number)=>act("time.wait",{seconds:String(seconds)});
  const move=async(destination:string)=>{await act("navigation.move",{destination});await act("time.continue");};
  const phase=()=>game.host.service<UnifiedStoryV1>(UNIFIED_STORY_V1)!.status(pack.hooks[0].id);
  try{
    await game.opening!.confirm({name:"新生",class:"class-b"});
    await wait(4200);
    const earlyCalls=calls;
    await wait(300);
    const offered=phase()?.phase;
    if(mode==="paper"||mode==="online"){
      await move("教室");
      await act("commission.inspect");await act("commission.accept");
      await move("图书馆");await act("commission.prepare",{mode});
      await move("教室");await act("commission.submit");
    }
    for(let i=0;i<4;i++) await wait(86400);
    const count=(type:string)=>game.host.history().filter(e=>e.type===type).length;
    const flags=game.host.service<StoryFlagsV1>(STORY_FLAGS_V1)!;
    return {earlyCalls,calls,offered,status:phase(),received:count("commission.received"),completed:count("commission.completed"),
      flags:Object.fromEntries(pack.flags.map(f=>[f.id,flags.changes(f.id).at(-1)?.value??f.initial]))};
  }finally{await game.close();}
}
