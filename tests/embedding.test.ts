import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import test, { type TestContext } from "node:test";
import { boot } from "../src/host/boot.ts";
import { openAIEmbeddings, type EmbeddingBinding } from "../src/plugins/embedding-openai/index.ts";
import { EMBEDDING_V1, type EmbeddingV1 } from "../src/sdk/services/embedding.ts";
import { ModelError } from "../src/sdk/services/model-error.ts";
import { LOCATION_V1, type LocationV1 } from "../src/sdk/services/location.ts";
import type { PluginModule } from "../src/sdk/index.ts";
import { campus } from "../src/worlds/profiles.ts";

const settings: EmbeddingBinding = {
  provider: "siliconflow", baseUrl: "https://api.siliconflow.cn/v1/", apiKey: "fake-test-only",
  model: "Qwen/Qwen3-Embedding-0.6B", revision: "test-1", dimensions: 2,
};
const row = (index = 0, embedding: unknown = [1, 2]) => ({ index, embedding });
const payload = (data: unknown[], model = settings.model) => ({ model, data, object: "list" });
const mount = (options: Partial<EmbeddingBinding> = {}) =>
  boot({ id: "encoding-test", plugins: [...campus.plugins, openAIEmbeddings({ ...settings, ...options })] });
const safeError = (code: string, retryable = false) => (e: unknown) => {
  assert.ok(e instanceof ModelError);
  assert.equal(e.code, code);
  assert.equal(e.retryable, retryable);
  assert.doesNotMatch(String(e.stack) + JSON.stringify(e), /fake-test-only|private-text|private-error/);
  return true;
};

// Preserve the real fetch HTTP stack but only send dummy test data to a local ephemeral socket.
async function loopback(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const original = globalThis.fetch;
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    urls.push(url);
    return original("http://127.0.0.1:" + addr.port + new URL(url).pathname, init);
  });
  return urls;
}

test("embeddings: real local POST orders batches, preserves input and keeps secrets outside the profile", async t => {
  const requests: unknown[] = [];
  const urls = await loopback(t, async (req, res) => {
    let text = "";
    req.setEncoding("utf8");
    for await (const piece of req) text += piece;
    requests.push([req.method, req.url, req.headers.authorization, req.headers["content-type"], JSON.parse(text)]);
    res.end(JSON.stringify(payload([row(1, [0, -2]), row(0)])));
  });
  const binding = { ...settings };
  const plugin = openAIEmbeddings(binding);
  binding.baseUrl = "https://changed.invalid";
  binding.apiKey = "changed";
  assert.doesNotMatch(JSON.stringify(plugin), /fake-test-only|apiKey|siliconflow\.cn/);
  const host = await boot({ id: "batch", plugins: [...campus.plugins, plugin] });
  t.after(() => host.close());
  const encoder = host.service<EmbeddingV1>(EMBEDDING_V1)!;
  const texts = ["  读书会  ", "归还图书"];
  const pending = encoder.embed(texts);
  texts[0] = "changed";
  assert.deepEqual(await pending, [[1, 2], [0, -2]]);
  assert.deepEqual(urls, ["https://api.siliconflow.cn/v1/embeddings"]);
  assert.deepEqual(requests, [["POST", "/v1/embeddings", "Bearer fake-test-only", "application/json",
    { model: settings.model, input: ["  读书会  ", "归还图书"], encoding_format: "float" }]]);
  assert.equal(encoder.space.revision, "test-1");
  assert.ok(Object.isFrozen(encoder.space));
  assert.deepEqual(host.history(), []);
});

test("embeddings: one consumer works with a changed endpoint, model and replacement plugin, or can be omitted", async t => {
  const calls: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    calls.push([url, body.model, body.dimensions, body.input]);
    return Response.json(payload([row()], body.model));
  });
  const consumer: PluginModule = { id: "test-encoder", version: "1.0.0", inject: [EMBEDDING_V1],
    provides: ["fixture.encode.v1"], apply(ctx) {
      const source = ctx.get(EMBEDDING_V1) as EmbeddingV1;
      ctx.provide("fixture.encode.v1", { run: () => source.embed(["查询"]) });
    } };
  const alternate: PluginModule = { id: "offline-encoder", version: "2.1.0", inject: [], provides: [EMBEDDING_V1],
    apply(ctx) {
      ctx.provide(EMBEDDING_V1, { space: { provider: "other", model: "fake", revision: "a", dimensions: 2 },
        async embed(input) { return input.map(() => [8, 9]); } } satisfies EmbeddingV1);
    } };
  const remote = openAIEmbeddings({ ...settings, baseUrl: "https://example.invalid/proxy/v1", provider: "other",
    model: "text-embedding-3-small", requestDimensions: true });
  for (const [entry, expected] of [[openAIEmbeddings(settings), [1, 2]], [remote, [1, 2]],
    [{ module: alternate, config: null }, [8, 9]], [{ module: { ...alternate, version: "2.2.0" }, config: null }, [8, 9]]] as const) {
    const host = await boot({ id: "swap", plugins: [...campus.plugins, entry, { module: consumer, config: null }] });
    try {
      const reader = host.service<{ run(): Promise<number[][]> }>("fixture.encode.v1")!;
      assert.deepEqual(await reader.run(), [expected]);
    } finally { await host.close(); }
  }
  assert.deepEqual(calls, [
    ["https://api.siliconflow.cn/v1/embeddings", settings.model, undefined, ["查询"]],
    ["https://example.invalid/proxy/v1/embeddings", "text-embedding-3-small", 2, ["查询"]],
  ]);
  await assert.rejects(boot({ id: "missing", plugins: [{ module: consumer, config: null }] }), /plugin_dependency_missing/);
  const plain = await boot(campus);
  try {
    assert.equal(plain.service(EMBEDDING_V1), undefined);
    assert.equal(plain.service<LocationV1>(LOCATION_V1)?.current(), "教室");
  } finally { await plain.close(); }
});

test("embeddings: refuse unsafe binding, profile overrides and malformed input before sending", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  for (const baseUrl of ["http://example.org", "https://user:key@example.org", "https://host/?key=secret",
    "https://host/#fragment", "file:///a", "https://", "https://example.org\\host"]) {
    assert.throws(() => openAIEmbeddings({ ...settings, baseUrl }), /embedding_endpoint_invalid/);
  }
  for (const change of [{ apiKey: "" }, { apiKey: "a\nb" }, { dimensions: 0 }, { timeoutMs: -1 }, { model: "" }]) {
    assert.throws(() => openAIEmbeddings({ ...settings, ...change }), /embedding_/);
  }
  const entry = openAIEmbeddings(settings);
  await assert.rejects(boot({ id: "tamper", plugins: [{ module: entry.module, config: { endpoint: "https://other.invalid" } }] }));
  const host = await mount();
  t.after(() => host.close());
  const encoder = host.service<EmbeddingV1>(EMBEDDING_V1)!;
  for (const bad of [[], [" "], ["a", ""], new Array(2), Array(65).fill("x"), ["x".repeat(32769)],
    Array(5).fill("x".repeat(32768)), [123]]) {
    await assert.rejects(encoder.embed(bad), safeError("embedding_input_invalid"));
  }
  await assert.rejects(encoder.embed(["x"], AbortSignal.abort("private-error")), safeError("embedding_cancelled"));
  assert.equal(fetch.mock.callCount(), 0);
});

test("embeddings: no partial results for malformed, oversized or misaligned responses", async t => {
  let reply = "";
  t.mock.method(globalThis, "fetch", async () => new Response(reply));
  const host = await mount();
  t.after(() => host.close());
  const encoder = host.service<EmbeddingV1>(EMBEDDING_V1)!;
  for (reply of ["private-error", " ".repeat(20_000) + JSON.stringify(payload([row(), row(1)])),
    JSON.stringify(payload([row(), row(1)], "another-model")),
    ...[[], [row()], [row(), row()], [row(), row(2)], [row(), row(-1)], [row(), row(1.5)],
        [row(), row(1, [0, 0])], [row(), row(1, [1])], [row(), row(1, ["1", 2])], [row(), row(1, [1e100, 0])],
        [row(), row(1, "base64")], [row(), null]].map(data => JSON.stringify(payload(data)))]) {
    await assert.rejects(encoder.embed(["private-text", "q"]), safeError("embedding_response_invalid"));
  }
  reply = JSON.stringify(payload([row()]));
  assert.deepEqual(await encoder.embed(["q"]), [[1, 2]]);
  assert.deepEqual(host.history(), []);
});

test("embeddings: HTTP errors remain sanitized, no hidden retries or redirects", async t => {
  let status = 401, code = "", served = 0;
  const requests = await loopback(t, (_req, res) => {
    served++;
    res.writeHead(status, status === 307 ? { Location: "/unexpected" } : {});
    res.end(JSON.stringify({ error: { code, message: "private-text private-error fake-test-only" } }));
  });
  const host = await mount();
  t.after(() => host.close());
  const encoder = host.service<EmbeddingV1>(EMBEDDING_V1)!;
  const trials = [[401, "", "model_auth_failed", false], [429, "insufficient_quota", "model_quota_exhausted", false],
    [429, "rate_limit_exceeded", "model_rate_limited", true], [429, "", "model_rate_limited", false],
    [503, "", "model_unavailable", true], [307, "", "embedding_transport_failed", false]] as const;
  for (const [http, reason, expected, retryable] of trials) {
    status = http; code = reason;
    await assert.rejects(encoder.embed(["private-text"]), safeError(expected, retryable));
  }
  assert.equal(requests.length, trials.length);
  assert.equal(served, trials.length);
  assert.deepEqual(host.history(), []);
});

test("embeddings: timeout, caller cancellation and Cordis shutdown abort stalled bodies", async t => {
  const waiting: (() => void)[] = [];
  await loopback(t, (_req, res) => {
    res.writeHead(200);
    res.write('{"data":[');
    waiting.shift()?.();
  });
  const short = await mount({ timeoutMs: 150 });
  try {
    await assert.rejects(short.service<EmbeddingV1>(EMBEDDING_V1)!.embed(["x"]), safeError("model_timeout", true));
  } finally { await short.close(); }
  const host = await mount();
  t.after(() => host.close());
  const encoder = host.service<EmbeddingV1>(EMBEDDING_V1)!;
  for (const action of ["cancel", "close"]) {
    const received = new Promise<void>(resolve => waiting.push(resolve));
    const abort = new AbortController();
    const pending = assert.rejects(encoder.embed(["x"], abort.signal), safeError("embedding_cancelled"));
    await Promise.race([received, pending.then(() => assert.fail("request ended before cancellation"))]);
    if (action === "cancel") abort.abort(Error("private-error"));
    else await host.close();
    await pending;
  }
  await assert.rejects(encoder.embed(["x"]), safeError("embedding_cancelled"));
});

test("embeddings: network error redaction and recovery with a full 1024-dimensional response", async t => {
  const vector = Array.from({ length: 1024 }, (_, i) => Math.sin(i));
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++attempts === 1) throw new TypeError("private-error private-text fake-test-only");
    return Response.json(payload([row(0, vector)]));
  });
  const host = await mount({ dimensions: 1024, requestDimensions: true });
  t.after(() => host.close());
  const encoder = host.service<EmbeddingV1>(EMBEDDING_V1)!;
  await assert.rejects(encoder.embed(["private-text"]), safeError("embedding_transport_failed"));
  assert.equal(attempts, 1);
  assert.deepEqual(await encoder.embed(["新查询"]), [vector]);
  assert.equal(encoder.space.dimensions, 1024);
  assert.deepEqual(host.history(), []);
});
