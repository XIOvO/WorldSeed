import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeOpening, describeOpeningFailure, openingFailure, openingReviewTimeoutMs } from "../src/adapters/opening-diagnostics.ts";
import { reviewStart } from "../src/adapters/scene-review.ts";
import { startWebServer } from "../src/web-server.ts";
import { createModelAccess } from "../src/adapters/model-access.ts";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";

const multiline =
  '{"profile":"第一段\n第二段，保留 ,}","scene":"放学了。","location":"教室","relationships":[],}';
test("repair opening formatting without inventing missing data", () => {
  assert.throws(() => JSON.parse(multiline));
  assert.deepEqual(decodeOpening(multiline), {
    profile: "第一段\n第二段，保留 ,}",
    scene: "放学了。",
    location: "教室",
    relationships: [],
  });
  assert.throws(() => decodeOpening('{"profile":"未完成'));
  assert.throws(() => decodeOpening("{}{}"));
});
test("lookup and second request have different safe diagnoses", async () => {
  const start = { date: "2016-04-11", time: "15:30", location: "教室", fields: [] };
  for (const phase of ["initial", "lookup", "final"]) {
    let calls = 0;
    await assert.rejects(
      reviewStart(
        start,
        "model",
        async () => {
          if (phase === "initial") throw Error("pi_timeout");
          if (++calls === 1) return { lookup: "校历" };
          throw Error("model_rate_limited");
        },
        new AbortController().signal,
        async () => {
          if (phase === "lookup") throw Error("do-not-show-example");
          return {};
        },
      ),
      (err) => {
        const info = describeOpeningFailure(err, 3400);
        assert.equal(
          info.tag,
          "opening_" +
            phase +
            "_" +
            (phase === "initial"
              ? "pi_timeout"
              : phase === "lookup"
                ? "opening_lookup_failed"
                : "model_rate_limited"),
        );
        assert.ok(!info.error.includes("do-not-show-example"));
        return true;
      },
    );
  }
});
test("live opening Web route recovers multiline prose, distinguishes truncation and invalid JSON", async (t) => {
  const timeout = t.mock.method(AbortSignal, "timeout");
  const dataDir = mkdtempSync(join(tmpdir(), "opening-review-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const faux = fauxProvider({
    provider: "fixture-opening",
    models: [{ id: "demo" }],
    tokensPerSecond: 100000,
  });
  faux.setResponses([
    fauxAssistantMessage(multiline),
    fauxAssistantMessage('{"profile":"bad'),
    { ...fauxAssistantMessage("abc"), stopReason: "length" as const },
  ]);
  const access = createModelAccess({
    providers: { local: { provider: faux.provider, mode: "offline" } },
    models: { quality: { provider: "local", model: "demo", maxTokens: 16384, timeoutMs: 180000 } },
    defaultModel: "quality",
  });
  const server = await startWebServer({
    port: 0,
    debug:true,
    dataDir,
    modelAccess: access,
    assetsDir: null,
    game2Dir: null,
  });
  try {
    const start=await fetch(server.url+"/api/debug/journal",{
      method:"POST",headers:{"Content-Type":"application/json","x-worldseed-debug":"journal"},
      body:JSON.stringify({op:"start",level:"standard"})
    });
    assert.equal(start.status,200);
    const request = async () => {
      const r = await fetch(server.url + "/api/opening/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          answers: { name: "测试", "extra-settings": "希望从学校开始" },
          mode: "model",
        }),
      });
      return await r.json();
    };
    assert.equal((await request()).profile, "第一段\n第二段，保留 ,}");
    const limits = timeout.mock.calls.map(call=>call.arguments[0]);
    assert.ok(limits.includes(openingReviewTimeoutMs));
    assert.ok(!limits.includes(90000));
    assert.equal((await request()).code, "opening_initial_pi_response_invalid");
    assert.equal((await request()).code, "opening_initial_pi_response_incomplete");
  } finally {
    await server.close();
  }
  const dir=join(dataDir,"debug-journal");
  const records=readdirSync(dir).filter(f=>f.endsWith(".json")).map(f=>JSON.parse(readFileSync(join(dir,f),"utf8")));
  assert.ok(records.some(r=>r.path==="/api/opening/review" && r.error==="opening_initial_pi_response_invalid"));
  assert.ok(!JSON.stringify(records).includes("希望从学校开始"));
});

test("opening budget covers two full calls plus retrieval, and user abort is distinct",()=>{
  assert.equal(openingReviewTimeoutMs,2*180000+60000);
  const deadline=AbortSignal.abort(new DOMException("expired","TimeoutError"));
  const failure=openingFailure("final",Error("pi_cancelled"),deadline);
  assert.equal(failure.message,"opening_deadline");
  assert.match(describeOpeningFailure(failure,openingReviewTimeoutMs).error,/7 分钟/);
  assert.equal(openingFailure("initial",Error("pi_cancelled"),AbortSignal.abort()).message,"pi_cancelled");
  assert.equal(openingFailure("initial",Error("pi_timeout"),new AbortController().signal).message,"pi_timeout");
});
