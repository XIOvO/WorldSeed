import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWebModelsStore } from "../src/adapters/web-models.ts";

test("model settings survive reopen, reject invalid updates and test dimensions offline", async t => {
  const dir = mkdtempSync(join(tmpdir(), "ws-settings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = openWebModelsStore(dir);
  const config = store.getConfig();
  Object.assign(config.embedding, {
    enabled: true, baseUrl: "https://example.invalid/v1", model: "test",
    dimensions: 16, requestDimensions: true,
  });
  const token = "fake-local-test-token";
  const saved = store.save(config, { embedding: token });
  assert.equal(saved.keys.embedding.hasKey, true);
  assert.ok(!JSON.stringify(saved).includes(token));
  config.embedding.dimensions = 0;
  assert.throws(() => store.save(config), /invalid_embedding_dimensions/);
  assert.deepEqual(store.publicView(), saved);
  const reopened = openWebModelsStore(dir);
  assert.deepEqual(reopened.publicView(), saved);
  for (const length of [16, 17]) {
    let captured: Request | undefined;
    const result = await reopened.testConnection({ kind: "embedding" }, async (url, init) => {
      captured = new Request(url, init);
      return Response.json({ data: [{ embedding: Array(length).fill(0.125) }] });
    });
    assert.equal(captured?.url, "https://example.invalid/v1/embeddings");
    assert.equal(captured?.headers.get("authorization"), "Bearer " + token);
    assert.equal((await captured.json()).dimensions, 16);
    assert.equal(result.ok, length === 16);
  }
  reopened.save(saved.config, { embedding: null });
  assert.equal(openWebModelsStore(dir).publicView().keys.embedding.hasKey, false);
});

test("model discovery uses the matching provider only and never saves a draft",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"ws-model-list-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=openWebModelsStore(dir);
  const cfg=store.getConfig();
  cfg.llm.providers.main.baseUrl="https://example.invalid/v1";
  cfg.llm.models.quality.temperature=0.45;
  cfg.embedding.baseUrl="https://vectors.invalid/v1";
  store.save(cfg,{llm:{main:"test-main-key"},embedding:"test-vector-key"});
  const saved=openWebModelsStore(dir);
  assert.equal(saved.getConfig().llm.models.quality.temperature,0.45);
  const seen:string[]=[];
  const fake:typeof fetch=async(url,init)=>{
    seen.push(String(url)+" "+new Headers(init?.headers).get("authorization"));
    assert.equal(init?.redirect,"error");
    return Response.json({data:[{id:"z"},{id:"a"},{id:"a"},{id:null}]});
  };
  const req={kind:"llm",provider:"main",baseUrl:cfg.llm.providers.main.baseUrl};
  assert.deepEqual(await saved.listModels(req,fake),["a","z"]);
  await saved.listModels({kind:"embedding",baseUrl:cfg.embedding.baseUrl},fake);
  const next={...req,baseUrl:"https://new.invalid/v1"};
  await assert.rejects(saved.listModels(next,fake),/provider_changed/);
  const changed=structuredClone(saved.getConfig());
  changed.llm.providers.main.baseUrl="https://different.example/v1";
  assert.throws(()=>saved.save(changed,{llm:{main:" "}}),/地址/);
  await saved.listModels({...next,key:"test-draft-key"},fake);
  assert.deepEqual(seen,["https://example.invalid/v1/models Bearer test-main-key","https://vectors.invalid/v1/models Bearer test-vector-key","https://new.invalid/v1/models Bearer test-draft-key"]);
  cfg.llm.providers.main.baseUrl=next.baseUrl;
  assert.throws(()=>saved.save(cfg),/地址已改变/);
  assert.equal(openWebModelsStore(dir).getConfig().llm.providers.main.baseUrl,req.baseUrl);
});

test("saving one preset updates only that model and survives reopening",t=>{
  const dir=mkdtempSync(join(tmpdir(),"ws-single-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=openWebModelsStore(dir);
  const original=store.getConfig();
  store.save(original,{llm:{main:"fake-test-key"}});
  const expected=store.getConfig();
  const draft=structuredClone(expected);
  draft.llm.models.compact.temperature=0.8;
  draft.llm.models.quality.temperature=0.31;
  draft.embedding.dimensions=0;
  expected.llm.models.quality.temperature=0.31;
  store.savePreset("quality",draft.llm.models.quality);
  assert.deepEqual(openWebModelsStore(dir).getConfig(),expected);
  assert.throws(()=>store.savePreset("quality",{...draft.llm.models.quality,provider:"missing"}));
  assert.throws(()=>store.savePreset("__proto__",draft.llm.models.quality));
  assert.deepEqual(store.getConfig(),expected);
  store.savePreset("custom",draft.llm.models.compact);
  const reopened=openWebModelsStore(dir);
  assert.equal(reopened.getConfig().llm.models.custom.temperature,0.8);
  assert.equal(reopened.publicView().keys.llm.main.hasKey,true);
});

test("DeepSeek beta chat preset discovers models on the public endpoint",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"ws-deepseek-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=openWebModelsStore(dir);
  const models=await store.listModels({kind:"llm",provider:"main",baseUrl:"https://api.deepseek.com/beta/",key:"fixture"}, async(url,init)=>{
    assert.equal(url,"https://api.deepseek.com/models");
    assert.equal(init?.method,"GET");
    return Response.json({data:[{id:"deepseek-flash"}]});
  });
  assert.deepEqual(models,["deepseek-flash"]);
});
test("native discovery and connection use the correct endpoints and local connections allow no key",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"ws-native-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const store=openWebModelsStore(dir);
 const cfg=store.getConfig();
 const content=[{type:"text",text:"OK"}];
 for(const [baseUrl,route] of [["https://api.anthropic.com/v1","messages"],["https://api.cohere.ai/v2","chat"],["http://localhost:11434/v1","chat/completions"]]){
 const local=baseUrl.includes("localhost");
 const key=local?"":"fixture";
 const models=await store.listModels({kind:"llm",provider:"main",baseUrl,key},async(url,init)=>{
 assert.equal(url,baseUrl.replace("/v2","/v1")+"/models");
 if(route==="messages")assert.equal(new Headers(init?.headers).get("x-api-key"),key);
 return Response.json(route==="chat"?{models:[{name:"demo"}]}:{data:[{id:"demo"}]});
 });
 assert.deepEqual(models,["demo"]);
 cfg.llm.providers.main.baseUrl=baseUrl;
 const {checkConnection}=await import("../src/adapters/models/connection.ts");
 const result=await checkConnection(cfg,{llm:{main:key},embedding:"",decision:""},{kind:"llm"},async(url,init)=>{
 assert.equal(url,baseUrl+"/"+route);
 if(local)assert.equal(new Headers(init?.headers).has("authorization"),false);
 return Response.json(local?{choices:[{message:{content:"OK"}}]}:{content,message:{content}});
 });
 assert.ok(result.ok,result.error);
 assert.match(result.detail,/OK/);
 }
});

test("local discovery falls back only after 404 on the same Ollama origin",async t=>{
 const dir=mkdtempSync(join(tmpdir(),"ws-local-list-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const store=openWebModelsStore(dir);
 const urls:string[]=[];
 const models=await store.listModels({kind:"llm",baseUrl:"http://localhost:11434/v1"},async url=>{
 urls.push(String(url));
 return urls.length===1?new Response(null,{status:404}):Response.json({models:[{name:"local:8b"}]});
 });
 assert.deepEqual(urls,["http://localhost:11434/v1/models","http://localhost:11434/api/tags"]);
 assert.deepEqual(models,["local:8b"]);
});
