import test from "node:test";
import assert from "node:assert/strict";
import {classify,evaluateJev,model,rateNano} from "../src/adapters/jev-evaluation.ts";
import {smoke,suite,type EvalCase} from "../src/jev-cases.ts";
import {parseArgs} from "../src/jev-eval.ts";
import {normalizeTypedRequest} from "../src/sdk/services/typed-decision.ts";

const key="test-not-a-credential";
const live=parseArgs(["--live"]);
function reply(c:EvalCase,tokens=200,wrong=false){
  const answers=Object.fromEntries(Object.entries(c.request.questions).map(([k,q])=>{
    const expected=c.expected[k];
    if(q.type==="boolean")return [k,{type:"noul",noul:expected===true ? .95 : .05}];
    if(q.type==="score"){
      const score=c===smoke || (!wrong && k===c.expected.top)?2:0;
      return [k,{type:"score",score,confidence:1,probabilities:{"0":score===0?1:0,"1":0,"2":score===2?1:0}}];
    }
    const choice=wrong?"everyday":expected;
    return [k,{type:"choice",choice,confidence:1,probabilities:Object.fromEntries(
      Object.keys(q.criteria).map(x=>[x,Number(x===choice)]))}];
  }));
  return Response.json({model,answers,usage:{input_tokens:tokens,output_tokens:17}});
}

test("evaluation defaults offline, refuses ambiguous arguments and sends nothing without an explicit binding",async()=>{
  let sent=0;
  const transport:typeof fetch=async()=>{sent++;throw Error("unexpected");};
  const report=await evaluateJev(parseArgs([]),{transport});
  assert.equal(report.mode,"offline");
  assert.equal(report.completed,24);
  assert.equal(report.questions,54);
  assert.equal(report.estimatedUsd,0);
  assert.equal(report.metrics,null);
  assert.equal(report.usage,null);
  assert.deepEqual(report.rows,[]);
  await assert.rejects(evaluateJev(live,{transport}),/jev_key_required/);
  await assert.rejects(evaluateJev({...live,budgetUsd:1},{key,transport}),/jev_options_invalid/);
  for(const a of [["--live","--repeat","2"],["--suite","--smoke"],["--budget","NaN"],["--budget","0.11"],
    ["--repeat","4"],["--key","secret"],["--live","--live"],["--live","--suite","--repeat","0"]])
    assert.throws(()=>parseArgs(a),/jev_options_invalid/);
  assert.equal(sent,0);
});

test("one live probe uses the pinned official endpoint and a single mixed batch via injected HTTP",async()=>{
  let count=0;
  const result=await evaluateJev(live,{key,transport:async(url,init)=>{
    count++;
    assert.equal(String(url),"https://api.typesafe.ai/v1/systemone");
    assert.equal(init?.redirect,"error");
    assert.equal(init?.method,"POST");
    assert.equal(new Headers(init.headers).get("authorization"),"Bearer "+key);
    const b=JSON.parse(String(init.body));
    assert.equal(b.model,"jev-1.16.0");
    assert.deepEqual(Object.keys(b).sort(),["model","questions","state"]);
    assert.deepEqual(Object.values(b.questions).map(q=>(q as {type:string}).type),["choice","noul","score"]);
    return reply(smoke);
  }});
  assert.equal(count,1);
  assert.equal(result.stop,null);
  assert.equal(result.rows[0].correct,true);
  assert.equal(result.metrics,null);
  assert.deepEqual(result.usage,{inputTokens:200,outputTokens:17});
  assert.ok([4200,8400].includes(result.rows[0].nanoUsd));
  assert.doesNotMatch(JSON.stringify(result),/test-not-a-credential|带我去图书馆/);
});

test("balanced dataset, repeat agreement, false permissions and ranking ties measured separately",async()=>{
  assert.equal(new Set(suite.map(c=>c.id)).size,24);
  for(const task of ["intent","dialogue","past","recall"])
    for(const language of ["zh","ja","mixed"])
      assert.equal(suite.filter(c=>c.task===task && c.language===language).length,2);
  for(const c of suite)normalizeTypedRequest(c.request);
  let i=0;
  const result=await evaluateJev({...live,suite:true,repeats:2},{key,transport:async(_,init)=>{
    const c=suite[i++%suite.length];
    const b=JSON.parse(String(init!.body));
    assert.deepEqual(b.state,c.request.state);
    assert.equal(Object.hasOwn(b,"expected"),false);
    return reply(c,123,i>suite.length && ["engagement","seaside"].includes(c.id));
  }});
  assert.equal(result.stop,null);
  assert.equal(i,48);
  assert.equal(result.metrics!.correct,46);
  assert.equal(result.metrics!.total,48);
  assert.equal(result.metrics!.unique,24);
  assert.equal(result.metrics!.repeated,24);
  assert.equal(result.metrics!.agreements,22);
  assert.deepEqual(result.metrics!.flagged,[{id:"engagement",round:2}]);
  assert.deepEqual(result.metrics!.byLanguage.zh,{correct:14,total:16});
  assert.deepEqual(result.metrics!.byTask.recall,{correct:11,total:12});
  assert.equal(result.rows[24].predicted.top,"tie");
  assert.equal(result.usage!.inputTokens,48*123);
  assert.equal(result.questions,108);
  assert.ok(result.metrics!.p95Ms!>=result.metrics!.medianMs!);
  assert.equal(classify(suite[0],result.rows[0].answers).top,"m2");
});

test("UTC switch, conservative admission before sending and stopping between cases",async()=>{
  assert.equal(rateNano(Date.parse("2026-12-31T23:59:59.999Z")),21);
  assert.equal(rateNano(Date.parse("2027-01-01T00:00:00.000Z")),42);
  let count=0;
  const binding={key,transport:async()=>reply(suite[count++],65_536)};
  const refused=await evaluateJev({...live,suite:true,budgetUsd:.0027},binding);
  assert.equal(refused.stop?.code,"budget_exhausted");
  assert.equal(count,0);
  const report=await evaluateJev({...live,suite:true,budgetUsd:.003},binding);
  assert.equal(count,1);
  assert.equal(report.completed,1);
  assert.equal(report.stop?.code,"budget_exhausted");
  assert.equal(report.unresolvedReserveUsd,0);
  assert.ok(report.estimatedUsd<=.003);
});

test("failed batches stop, keep prior usage and never include response bodies, headers or transport messages",async()=>{
  for(const status of [401,402,429,529,200,0]){
    let attempts=0;
    const report=await evaluateJev({...live,suite:true},{key,transport:async()=>{
      if(++attempts===1)return reply(suite[0]);
      if(!status) throw Error(key);
      return new Response(key,{status});
    }});
    assert.equal(attempts,2);
    assert.equal(report.completed,1);
    assert.equal(report.usage?.inputTokens,200);
    assert.ok(report.stop?.code);
    assert.ok(report.unresolvedReserveUsd>0);
    assert.doesNotMatch(JSON.stringify(report),/test-not-a-credential/);
  }
});

test("pre-cancellation, wrong model and invalid token usage do not produce successful measurements",async()=>{
  const stopped=await evaluateJev(live,{key,signal:AbortSignal.abort(),transport:async()=>{throw Error("not called");}});
  assert.equal(stopped.stop?.code,"cancelled");
  for(const patch of [{model:"jev-1.14.0"},{usage:{input_tokens:0,output_tokens:4}},{usage:{input_tokens:65537,output_tokens:4}}]){
    const report=await evaluateJev(live,{key,transport:async()=>Response.json({...await reply(smoke).json(),...patch})});
    assert.equal(report.completed,0);
    assert.ok(report.stop);
  }
});
