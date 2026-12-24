import {replyTargets} from "../src/web/routes/gameplay.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { webDecisions } from "../src/adapters/web-decisions.ts";
import { defaultWebModelsConfig, openWebModelsStore } from "../src/adapters/web-models.ts";
import { startWebServer } from "../src/web-server.ts";
import { createModelAccess } from "../src/adapters/model-access.ts";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";

const config = {
  ...defaultWebModelsConfig().decision,
  enabled: true,
  useForIntent: true,
  useForPlot: true,
  useForRerank: true,
};
function harness() {
  const inputs: string[] = [];
  const transport: typeof fetch = async (_, init) => {
    const body = JSON.parse(String(init?.body));
    inputs.push(JSON.stringify(body.state));
    const answers: Record<string, unknown> = {};
    for (const name of Object.keys(body.questions)) {
      const q = body.questions[name];
      if (q.type === "noul") {
        answers[name] = { type: "noul", noul: name === "speech" ? 1 : 0 };
        continue;
      }
      if (q.type === "score") {
        answers[name] = { type: "score", score: name === "m1" ? 2 : 0, confidence: 1 };
        continue;
      }
      const choice = name === "audience" ? "n0" : "none";
      answers[name] = {
        type: "choice",
        choice,
        confidence: 1,
        probabilities: Object.fromEntries(Object.keys(q.criteria).map((k) => [k, k === choice ? 1 : 0])),
      };
    }
    return Response.json({ model: body.model, answers, usage: { input_tokens: 40, output_tokens: 4 } });
  };
  return { transport, inputs };
}

test("web decisions share one budget, preserve order on limit and skip disabled transport", async () => {
  const { inputs, transport } = harness();
  const service = await webDecisions(
    { config: { ...config, maxCalls: 2 }, apiKey: "fixture" },
    true,
    transport,
  );
  const rows = [{ text: "甲" }, { text: "乙" }],
    signal = new AbortController().signal;
  try {
    assert.equal((await service.rank("问题", rows, signal))[0].text, "乙");
    assert.equal(await service.relevant("委托", ["你好"], signal), false);
    assert.equal(await service.rank("问题", rows, signal), rows);
    assert.equal(inputs.length, 2);
    assert.equal(service.status().usage?.total.dispatched, 2);
  } finally {
    await service.close();
  }
  const disabled = await webDecisions({ config, apiKey: "fixture" }, false, transport);
  assert.equal(await disabled.rank("问题", rows, signal), rows);
  assert.equal(inputs.length, 2);
  await disabled.close();
});

test("web model profile uses saved decision settings, guards private input and routes a direct reply", async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-web-jev-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const store = openWebModelsStore(dataDir);
  store.save({ ...store.getConfig(), decision: config }, { decision: "fixture" });
  const faux = fauxProvider({ provider: "fixture-jev", models: [{ id: "chat" }] });
  faux.setResponses([fauxAssistantMessage(JSON.stringify({thought:"比企谷什么？",assessment:"地点待确认"}))]);
  const modelAccess = createModelAccess({
    providers: { faux: { provider: faux.provider, mode: "offline" } },
    models: { stage: { provider: "faux", model: "chat", maxTokens: 256, timeoutMs: 5000 } },
    defaultModel: "stage",
  });
  const { inputs, transport } = harness();
  const server = await startWebServer({
    dataDir,
    port: 0,
    host: "127.0.0.1",
    modelAccess,
    decisionTransport: transport,
  });
  try {
    const post = async (path: string, body: unknown) => {
      const response = await fetch(server.url + "/api/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200);
      return (await response.json()) as { kind: string; assessment?:string; recipients?: string[]; actors: string[] };
    };
    const state = await post("opening/confirm", { answers: { name: "测试", relation: "member" } });
    const interpret = (input: string) => post("action/interpret", { input });
    const reviewed=await interpret("我和他一起走了出去，一边想着，比企谷什么？");
    assert.equal(reviewed.kind,"narrative");
    assert.equal(reviewed.assessment,"地点待确认");
    assert.equal((await interpret("（暗自思考）")).kind, "clarify");
    assert.equal(inputs.length, 0);
    const result = await interpret("你昨天去走廊了吗？");
    assert.equal(result.kind, "dialogue");
    assert.deepEqual(result.recipients, [state.actors[0]]);
    assert.equal(inputs.length, 1);
    assert.ok(!inputs[0].includes("fixture"));
    await post("models/config", { config: { ...store.getConfig(), decision: { ...config, enabled: false } } });
    assert.equal((await interpret("我没打算去走廊。")).kind, "dialogue");
    assert.equal((await interpret("等10分钟")).kind, "confirmation");
    assert.equal(inputs.length, 1);
  } finally {
    await server.close();
  }
});
test("plot screening fails open and is independently optional", async () => {
  for (const useForPlot of [false, true]) {
    let calls = 0;
    const service = await webDecisions(
      { config: { ...config, useForPlot }, apiKey: "fixture" },
      true,
      async () => {
        calls++;
        return new Response(null, { status: 400 });
      },
    );
    try {
      assert.equal(await service.relevant("task", ["hello"], new AbortController().signal), true);
      assert.equal(calls, Number(useForPlot));
    } finally {
      await service.close();
    }
  }
});

test("a crowded room never implicitly selects the whole cast", () => {
  const actors = Array.from({length:9}, (_,i)=>String(i));
  assert.throws(()=>replyTargets(actors,[]), /recipient_required/);
  for(const ids of [actors, ["0","0"], ["absent"]])
    assert.throws(()=>replyTargets(actors,ids), /recipient_invalid/);
  assert.deepEqual(replyTargets(actors,["2"]),["2"]);
  assert.deepEqual(replyTargets(["2"],[]),["2"]);
  assert.deepEqual(replyTargets(actors,actors.slice(0,8)),actors.slice(0,8));
});
