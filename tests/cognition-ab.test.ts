import test from "node:test";
import assert from "node:assert/strict";
import { invoke, trials, MODEL } from "../src/experiments/cognition-ab.ts";

test("cognition experiment has 30 matched pairs, identical observations and counterbalanced order", () => {
  const all = trials(); assert.equal(all.length, 60); assert.equal(new Set(all.map(t => t.id)).size, 60);
  for (let i = 0; i < all.length; i += 2) {
    const [a,b] = all.slice(i,i+2).sort((x,y)=>x.arm.localeCompare(y.arm));
    assert.equal(a.prompt,b.prompt); assert.equal(a.actor,b.actor); assert.equal(a.repeat,b.repeat); assert.ok(b.system.startsWith(a.system + "\n"));
  }
  assert.equal(all.filter((t,i)=> i%2===0 && t.arm === "A").length,30/2);
});

test("cognition experiment uses official endpoint, fixed sampling, validated output and safe HTTP failure", async () => {
  const fake: typeof fetch = async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(init?.redirect, "error");
    const body=JSON.parse(String(init?.body)); assert.equal(body.model, MODEL); assert.equal(body.thinking.type,"disabled"); assert.equal(body.max_tokens,512);
    return new Response(JSON.stringify({model:MODEL,choices:[{finish_reason:"stop",message:{content:JSON.stringify({capability:"dialogue.speak.v1",args:{text:"你好"}})}}],usage:{total_tokens:20}}));
  };
  const t=trials()[0]; assert.equal((await invoke(t,"sk-fake-test-key",fake)).text,"你好");
  await assert.rejects(()=>invoke(t,"PASTE_DEEPSEEK_API_KEY_HERE",fake),/missing_or_invalid_key/);
  await assert.rejects(()=>invoke(t,"sk-fake-test-key",async()=>new Response("private body",{status:401})),/deepseek_http_401/);
});
