import {DOMAIN_REGISTRY,domainRegistry,object,string,type PluginModule,type Json} from "../../sdk/index.ts";
import {OPENING_V1,type OpeningV1} from "../../sdk/services/opening.ts";

// One event per recipient. No player-private fields or other actors' grants enter its payload.
export const origins:PluginModule={
  id:"wsp-origins",version:"1.0.0",inject:[DOMAIN_REGISTRY,OPENING_V1],provides:[],
  apply(ctx,config){
    if(!Array.isArray(config)||!config.length||config.length>32) throw Error("origin_config_invalid");
    const facts=config.map(row=>{
      const actorId=string(object(row).actor),shared=string(object(row).shared);
      if(!actorId.trim()||!shared.trim()||shared.length>500) throw Error("origin_fact_invalid");
      return {actorId,shared};
    });
    if(new Set(facts.map(r=>r.actorId)).size!==facts.length) throw Error("origin_duplicate");
    const start=ctx.get(OPENING_V1) as OpeningV1;
    const domain=domainRegistry(ctx).register({namespace:"origins",initial:false,
      commands:{"origins.seed":(state,payload)=>{
        if(state!==false||payload!==null||!start.current()) throw Error("origin_unavailable");
        return facts.map(({actorId,shared})=>({type:"origins.remembered",payload:{shared,
          metadata:{location:null,audience:[actorId],participants:[{kind:"player"},{kind:"actor",actorId}] as Json[]}}}));
      }},reducers:{"origins.remembered":()=>true}});
    ctx.effect(()=>domain.dispose);
  }
};
