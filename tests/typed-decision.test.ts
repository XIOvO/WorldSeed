import assert from "node:assert/strict";
import test from "node:test";
import { boot } from "../src/host/boot.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import type { PluginModule, WorldProfile } from "../src/sdk/index.ts";
import { TYPED_DECISION_V1, normalizeTypedRequest, validateTypedResult, type TypedDecisionV1, type TypedDecisionRequest } from "../src/sdk/services/typed-decision.ts";
import { jevTypedDecision } from "../src/plugins/typed-decision-jev/index.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { ModelError } from "../src/sdk/services/model-error.ts";

const request: TypedDecisionRequest = {state:{input:"一起去图书馆吧"},questions:{ intent:{type:"choice",instructions:"choose intent",criteria:{talk:"talk",invite:"invite"}}, explicit:{type:"boolean",instructions:"clear?",criteria:{true:"yes",false:"no"}}, impact:{type:"score",instructions:"rate",criteria:["low","medium","high"]}}};
const answer = () => ({model:"jev-1.14.0",answers:{intent:{type:"choice",choice:"invite",probabilities:{talk:.1,invite:.9},confidence:.8},explicit:{type:"boolean",probability:.75},impact:{type:"score",score:1.25,confidence:.6}},usage:{inputTokens:100,outputTokens:12}});
const wire = () => {const a=answer(); return {...a,answers:{...a.answers,explicit:{type:"noul",noul:.75}},usage:{input_tokens:100,output_tokens:12}};};
const ok = () => new Response(JSON.stringify(wire()));
const remote = (transport: typeof fetch, timeoutMs=10000, supplier:"typesafe"|"jevmodel"="typesafe") => ({module:jevTypedDecision({supplier,apiKey:"fixture-key",transport}),config:{supplier,model:"jev-1.14.0",timeoutMs}});
const consumer:PluginModule={id:"typed-test-consumer",version:"1",inject:[TYPED_DECISION_V1],provides:["fixture.decision"],apply(ctx){ const service=ctx.get(TYPED_DECISION_V1) as TypedDecisionV1; ctx.provide("fixture.decision",()=>service.evaluate(request)); }};
const profile=(p:WorldProfile["plugins"][number]):WorldProfile=>({id:"typed-test",plugins:[...agentCampus.plugins,p,{module:consumer,config:null}]});
const service=(h:Awaited<ReturnType<typeof boot>>)=>h.service<TypedDecisionV1>(TYPED_DECISION_V1)!;

test("typed decision: both supplier endpoints, shared request and normalized three question types",async()=>{
  for(const supplier of ["typesafe","jevmodel"] as const){let calls=0; const h=await boot(profile(remote(async(url,init)=>{
    calls++; assert.equal(url,supplier==="typesafe"?"https://api.typesafe.ai/v1/systemone":"https://jevmodel.org/v1/systemone"); assert.equal(init?.redirect,"error");
    assert.equal(new Headers(init?.headers).get("authorization"),"Bearer fixture-key"); const body=JSON.parse(String(init?.body));
    assert.equal(body.model,"jev-1.14.0"); assert.deepEqual(body.state,request.state); assert.equal(body.questions.explicit.type,"noul"); assert.equal(body.questions.impact.type,"score"); assert.equal(Object.keys(body.questions).length,3); return ok();
  },10000,supplier)));
    try{assert.deepEqual(await h.service<()=>Promise<unknown>>("fixture.decision")!(),answer()); assert.equal(calls,1); assert.deepEqual(h.history(),[]);}finally{await h.close();}
  }
});
test("typed decision: rejects malformed requests and illegal or incomplete distributions, answers and scores",async()=>{
  for(const bad of [{...request,questions:{}},{...request,state:NaN},{...request,state:{x:undefined}},{...request,state:"x".repeat(16001)},{...request,questions:{one:{type:"choice",instructions:"x",criteria:{a:"only"}}}}]) assert.throws(()=>normalizeTypedRequest(bad),/typed_decision_request_invalid/);
  const normalized=normalizeTypedRequest(request);
  for(const mutate of [(r:any)=>r.answers.intent.choice="not-offered",(r:any)=>r.answers.intent.probabilities.invite=1.1,(r:any)=>r.answers.intent.probabilities.talk=.7,(r:any)=>r.answers.explicit.probability=NaN,(r:any)=>r.answers.impact.score=3,(r:any)=>delete r.answers.explicit,(r:any)=>r.answers.extra={},(r:any)=>r.usage.inputTokens=-1]){const r=answer();mutate(r);assert.throws(()=>validateTypedResult(normalized,r),/typed_decision_response_invalid/);}
  let calls=0; const h=await boot(profile(remote(async()=>{calls++;return ok()})));
  try{await assert.rejects(service(h).evaluate({...request,questions:{}}),/typed_decision_request_invalid/); assert.equal(calls,0);}finally{await h.close();}
});
test("typed decision: malformed JSON, oversized response, mismatched pin, HTTP errors and network failures are safe and not retried",async()=>{
  for(const [transport,code] of [
    [async()=>new Response("private junk"),"typed_decision_response_invalid"],
    [async()=>new Response("x".repeat(64001)),"typed_decision_response_invalid"],
    [async()=>new Response(JSON.stringify({...wire(),model:"jev-1.15.0"})),"typed_decision_response_invalid"],
    [async()=>new Response("SECRET",{status:402}),"model_quota_exhausted"],
    [async()=>new Response("SECRET",{status:401}),"model_auth_failed"],
    [async()=>new Response("SECRET",{status:429}),"model_rate_limited"],
    [async()=>new Response("SECRET",{status:529}),"model_unavailable"],
    [async()=>{throw Error("SECRET")},"typed_decision_network_failed"],
  ] as const){let calls=0; const h=await boot(profile(remote(async()=>{calls++;return transport();})));
    try{await assert.rejects(service(h).evaluate(request),(e:unknown)=>e instanceof ModelError && e.code===code && !JSON.stringify(e).includes("SECRET")); assert.equal(calls,1); assert.deepEqual(h.history(),[]);}finally{await h.close();}
  }
});
test("typed decision: timeout, cancellation, unload and late responses fail without state mutation",async()=>{
  let calls=0; const h=await boot(profile(remote(async()=>{calls++;return new Promise<Response>(()=>{});},15)));
  try{await assert.rejects(service(h).evaluate(request),/typed_decision_timeout/);const abort=new AbortController();abort.abort();await assert.rejects(service(h).evaluate(request,abort.signal),/typed_decision_cancelled/); assert.equal(calls,1); assert.deepEqual(h.history(),[]);}finally{await h.close();}
  let finish!: (r:Response)=>void; const other=await boot(profile(remote(async()=>new Promise<Response>(resolve=>{finish=resolve;}))));
  const saved=service(other);const controller=new AbortController();const pending=saved.evaluate(request,controller.signal);controller.abort();await assert.rejects(pending,/typed_decision_cancelled/);finish(ok());
  const unloading=saved.evaluate(request);const rejection=assert.rejects(unloading,/typed_decision_cancelled/);await other.close();await rejection;finish(ok());await assert.rejects(saved.evaluate(request),/typed_decision_cancelled/);
});
test("typed decision: unchanged consumer accepts independent mock and compatible version, required missing rejects, optional omission plays",async()=>{
  const p=mockTypedDecision(()=>answer());
  for(const module of [p,{...p,version:"1.1.0"}]){const h=await boot(profile({module,config:null}));try{assert.deepEqual(await h.service<()=>Promise<unknown>>("fixture.decision")!(),answer());assert.deepEqual(h.history(),[]);}finally{await h.close();}}
  await assert.rejects(boot({id:"absent",plugins:[...agentCampus.plugins,{module:consumer,config:null}]}),/plugin_dependency_missing/);
  const h=await boot(agentCampus);try{assert.equal(h.service(TYPED_DECISION_V1),undefined);h.execute({id:"ordinary",type:"move.go",payload:{destination:"图书馆"}});assert.equal(h.history().length,1);}finally{await h.close();}
  await assert.rejects(boot(profile({module:jevTypedDecision({supplier:"typesafe",apiKey:"",transport:async()=>ok()}),config:{supplier:"typesafe",model:"jev-latest"}})),/typed_decision_jev_config_invalid/);
  await assert.rejects(boot(profile({module:jevTypedDecision({supplier:"typesafe",apiKey:"fake",transport:async()=>ok()}),config:{supplier:"jevmodel",model:"jev-latest"}})),/typed_decision_jev_config_invalid/);
});
