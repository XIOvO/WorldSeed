import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { preparePrice, type Pricing } from "../src/adapters/model-pricing.ts";
import { configuredModels, parseModelConfig, type ModelConfig } from "../src/adapters/model-config.ts";
import { checkModel, runModelCheck } from "../src/model-check.ts";
import { boot } from "../src/host/boot.ts";
import { DAILY_GENERATOR_V2, type DailyGeneratorV2 } from "../src/sdk/services/daily-memory.ts";

const price: Pricing = { mode: "tokens", currency: "CNY", multiplier: 0.5,
  rates: { input: 1, output: 2, cacheRead: 0.2, cacheWrite: 1 },
  tiers: [{ aboveInput: 80, rates: { input: 3, output: 4, cacheRead: 1, cacheWrite: 2 } }] };
function settings(): ModelConfig {
  return {
    providers: { a: { baseUrl: "https://test.invalid.example/v1/" }, b: { baseUrl: "http://localhost:8080/v1" } },
    models: {
      quick: { provider: "a", model: "demo/model", contextWindow: 8192, pricing: structuredClone(price) },
      deep: { provider: "b", model: "other", contextWindow: 8192,
        pricing: { currency: "USD", mode: "request", amount: 0.01, multiplier: 1.5 } },
    },
    defaultModel: "quick", tasks: { summary: "deep" },
  };
}
function reply(content = '{"id":"worldseed-1","ok":true}', tokens = 80) {
  const chunks: unknown[] = [
    { choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }] },
  ];
  if (tokens) chunks.push({ choices: [], usage: { prompt_tokens: tokens, completion_tokens: 12,
    completion_tokens_details: { reasoning_tokens: 4 }, prompt_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 } } });
  return new Response(chunks.map(x => "data: " + JSON.stringify(x) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "Content-Type": "text/event-stream" } });
}

test("actual Pi Chat Completions adapter sends only a bounded fixed probe and counts input and cache separately", async () => {
  let target = "", auth = "", redirect, body;
  const result = await checkModel(settings(), "character", { key: "abc-private",
    transport: async (url, init) => {
      target = String(url); auth = new Headers(init?.headers).get("authorization") ?? "";
      redirect = init?.redirect; body = JSON.parse(String(init?.body));
      return reply();
    } });
  assert.equal(target, "https://test.invalid.example/v1/chat/completions");
  assert.equal(redirect, "error");
  assert.equal(auth, "Bearer abc-private");
  assert.equal(result.validJsonShape, true, result.error);
  assert.ok(body);
  const request = body as Record<string, unknown>;
  assert.equal(request.model, "demo/model");
  assert.equal(request.max_tokens, 256);
  assert.deepEqual(request.stream_options, { include_usage: true });
  assert.match(JSON.stringify(body), /worldseed-1/);
  assert.doesNotMatch(JSON.stringify({ body, result }), /abc-private/);
  const row = result.usage.tasks[0];
  assert.deepEqual([row.input, row.cacheRead, row.cacheWrite, row.output], [50, 20, 10, 12]);
  assert.equal(row.estimatedCny, 0.000044);
  assert.equal(result.usage.pricedUsd, 0);
});

test("input tiers include cache, have inclusive upper bounds and apply to the whole request", async () => {
  const access = configuredModels(settings(), () => "mock", () => true, async () => reply(undefined, 81));
  await access.probe("character");
  assert.equal(access.usage().pricedCny, (51 * 3 + 20 + 20 + 48) * 0.5 / 1e6);
  const flat = preparePrice({ mode: "tokens", currency: "USD", rates: { input: 1, output: 4 } })!;
  assert.equal(flat.charge({ input: 8000, cacheRead: 1000, cacheWrite: 1000, output: 1000 }), 14000000);
  assert.equal(preparePrice(price)!.reserve(1000, 100), 1700000);
});

test("per-request tariffs work without usage and independent currency budgets do not offset each other", async () => {
  const cfg = settings();
  cfg.limits = { budgetCny: 0, budgetUsd: 0.015 };
  cfg.providers.b.streamUsage = false;
  cfg.providers.b.maxTokensField = "max_completion_tokens";
  let posts = 0;
  const access = configuredModels(cfg, () => "mock", () => true, async (url, init) => {
    posts++;
    assert.equal(String(url), "http://localhost:8080/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.max_completion_tokens, 256);
    assert.equal(body.stream_options, undefined);
    return reply(undefined, 0);
  });
  await assert.rejects(access.probe("character"), /model_budget_exceeded/);
  await access.probe("summary");
  await assert.rejects(access.probe("summary"), /model_budget_exceeded/);
  assert.equal(posts, 1);
  assert.equal(access.usage().tasks[0].missingUsage, 1);
  assert.equal(access.usage().pricedUsd, 0.015);
  assert.equal(access.usage().pricedCny, 0);
});

test("unreported token usage retains its currency reservation, unpriced requests remain optional", async () => {
  const cfg = settings();
  cfg.limits = { budgetCny: 0.1, budgetUsd: 0.1 };
  const access = configuredModels(cfg, () => "mock", () => true, async () => reply(undefined, 0));
  await access.probe("character");
  assert.ok(access.usage().uncertainCny > 0);
  assert.equal(access.usage().pricedCny, 0);
  assert.equal(access.usage().uncertainUsd, 0);
  const example = JSON.parse(readFileSync("models.example.json", "utf8"));
  const demo = await checkModel(example, "summary");
  assert.equal(demo.validJsonShape, true);
  assert.equal(demo.usage.tasks[0].estimatedCny, null);
  assert.equal(demo.usage.tasks[0].estimatedUsd, null);
  await assert.rejects(checkModel(example, "character", { key: "unused", transport: async () => reply() }), /model_endpoint_placeholder/);
});

test("config-driven client can serve the existing daily task, with provider and actor grants", async () => {
  const access = configuredModels(settings(), p => p + "-secret", r => r.task === "summary" && r.actorId === "a",
    async () => reply('{"entries":[]}'));
  const entry = access.summary("dialogue", (id, day) => id === "a" && day === 1);
  assert.doesNotMatch(JSON.stringify(entry), /secret|localhost|demo\/model/);
  const h = await boot({ id: "configured", plugins: [entry] });
  try {
    const generator = h.service<DailyGeneratorV2>(DAILY_GENERATOR_V2)!;
    const input = { actorId: "a", day: 1, evidence: [], cognition: [] };
    await assert.rejects(generator.generate({ ...input, day: 2 }), /summary_export_denied/);
    await generator.generate(input);
    assert.equal(access.actorUsage("a")[0].estimatedUsd, 0.015);
  } finally { await h.close(); }
});

test("schema errors, invalid JSON and upstream errors are distinguishable and redact response bodies", async () => {
  for (const [response, code] of [
    [reply('{"id":"wrong","ok":true}'), "model_probe_schema_invalid"],
    [reply("private-upstream-body"), "pi_response_invalid"],
    [new Response('{"error":{"message":"private-upstream-body"}}', { status: 401 }), "model_auth_failed"],
  ] as const) {
    const result = await checkModel(settings(), "character", { key: "secret-123", transport: async () => response });
    assert.equal(result.error, code);
    assert.equal(result.usage.calls, 1);
    assert.doesNotMatch(JSON.stringify(result), /private-upstream-body|secret-123/);
  }
});

test("invalid credentials in config, insecure or malformed endpoints, routing and price mistakes fail before dispatch", () => {
  for (const url of ["http://outside.example/v1", "https://user:secret@api.test", "https://api.test?key=1",
    "https://api.test/v1/chat/completions", "file:///tmp/data", "https://api.test/#key"]) {
    const config = settings();
    config.providers.a.baseUrl = url;
    assert.throws(() => parseModelConfig(config), /model_file_invalid/);
  }
  const config = settings();
  const tooSmall = settings();
  tooSmall.models.quick.contextWindow = 4096;
  assert.throws(() => parseModelConfig(tooSmall), /model_context_too_small/);
  assert.throws(() => parseModelConfig({ ...config, apiKey: "private" }), /model_file_invalid/);
  assert.throws(() => parseModelConfig({ ...config, tasks: { char: "quick" } }), /model_file_invalid/);
  assert.throws(() => parseModelConfig({ ...config, limits: { budgetUsd: 1 } }), /model_currency_budget_required/);
  assert.throws(() => parseModelConfig({ ...config, tasks: { character: "typo" } }), /model_route_invalid/);
  assert.throws(() => preparePrice({ ...price, multiplier: -1 }), /model_price_invalid/);
  const rates = { input: 1, output: 1 };
  assert.throws(() => preparePrice({ currency: "USD", mode: "tokens", rates,
    tiers: [{ aboveInput: 30, rates }, { aboveInput: 30, rates }] }), /model_price_invalid/);
});

test("command-line simulation and argument errors never read keys", async () => {
  const key = (): never => { throw Error("unexpected key access"); };
  const flags = ["--config", "models.example.json", "--task", "summary"];
  assert.equal(await runModelCheck(flags, key), true);
  await assert.rejects(runModelCheck([...flags, "--api-key", "test"], key), /model_arguments_invalid/);
  await assert.rejects(runModelCheck([...flags, "--task", "character"], key), /model_arguments_invalid/);
  await assert.rejects(runModelCheck(["--live", "--list"], key), /model_arguments_invalid/);
});
for(const [baseUrl,native] of [["https://api.anthropic.com/v1","messages"],["https://api.cohere.ai/v2","chat"]]){
 test("Pi runtime reads native "+native+" text and usage",async()=>{
 const config=settings();
 config.providers.a={baseUrl};
 let called=false;
 const result=await checkModel(config,"character",{key:"abc-private",transport:async(url,init)=>{
 called=true;
 assert.equal(url,baseUrl+"/"+native);
 const headers=new Headers(init?.headers);
 const body=JSON.parse(String(init?.body));
 assert.equal(body.stream,false);
 assert.equal(body.max_tokens,256);
 assert.match(JSON.stringify(body),/worldseed-1/);
 const content=[{type:"text",text:'{"id":"worldseed-1","ok":true}'}];
 const tokens={input_tokens:40,output_tokens:12};
 if(native==="messages"){
 assert.equal(headers.get("x-api-key"),"abc-private");
 assert.equal(headers.has("authorization"),false);
 return Response.json({content,usage:tokens});
 }
 assert.equal(headers.get("authorization"),"Bearer abc-private");
 return Response.json({message:{content},usage:{tokens}});
 }});
 assert.ok(called);
 assert.equal(result.validJsonShape,true,result.error);
 assert.equal(result.usage.tasks[0].input,40);
 });
}
