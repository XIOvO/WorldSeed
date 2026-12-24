import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { loadAssetPack, safeResolve } from "../src/adapters/asset-pack.ts";
import { createModelAccess } from "../src/adapters/model-access.ts";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { createPresentationStore, inferEmotionTag } from "../src/adapters/stage-presentation.ts";
import { buildPlayerProjection } from "../src/adapters/web-projection.ts";
import { startWebServer } from "../src/web-server.ts";
import { fillOregairuOpeningDefaults, offlineOregairuClub } from "../src/worlds/oregairu-club.ts";

function tempDir(t: TestContext, prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("safeResolve rejects traversal and allows clean nested paths", () => {
  const root = "F:\\example\\assets";
  assert.equal(safeResolve(root, "../secret.txt"), null);
  assert.equal(safeResolve(root, "..%2fsecret.txt"), null);
  assert.equal(safeResolve(root, "bg\\..\\..\\secret.txt"), null);
  assert.equal(safeResolve(root, "bg/bg02/day.png\0.png"), null);
  assert.ok(safeResolve(root, "bg/bg02/day.png")?.endsWith("bg\\bg02\\day.png"));
});

test("oregairu-club offline flow: opening, speak, move, wait, and projection isolation", async t => {
  const dir = tempDir(t, "ws-club-");
  const savePath = join(dir, "club.sqlite");
  const assets = loadAssetPack(null, null);
  const game = await openPlayerWorld(offlineOregairuClub(), savePath);
  try {
    const before = buildPlayerProjection("oregairu-club", game, assets, { number: 1, label: "init" });
    assert.equal(before.opening.required, true);
    assert.deepEqual(before.actors, []);
    assert.equal(before.stage.backgroundUrl, null);
    assert.equal("evidence" in before, false);
    assert.equal("memory" in before, false);
    assert.equal("cognition" in before, false);

    await game.opening!.confirm(fillOregairuOpeningDefaults({ name: "比企谷", relation: "member" }));
    const afterOpen = buildPlayerProjection("oregairu-club", game, assets, { number: 1, label: "init" });
    assert.equal(afterOpen.opening.required, false);
    assert.equal(afterOpen.location, "侍奉部部室");
    assert.deepEqual([...afterOpen.actors].sort(), ["由比滨结衣", "雪之下雪乃"]);

    await game.speak("下午好，今天有什么事？", ["雪之下雪乃", "由比滨结衣"]);
    const afterSpeak = buildPlayerProjection("oregairu-club", game, assets, { number: 1, label: "init" });
    assert.ok(afterSpeak.transcript.length >= 3);
    assert.equal(afterSpeak.transcript[0].speaker, null);
    assert.equal(afterSpeak.transcript[0].text, "下午好，今天有什么事？");

    await game.explicit({ id: "navigation.move", args: { destination: "走廊" } });
    await game.explicit({ id: "time.continue", args: {} });
    const afterMove = buildPlayerProjection("oregairu-club", game, assets, { number: 1, label: "init" });
    assert.equal(afterMove.location, "走廊");
    assert.deepEqual(afterMove.actors, []);
  } finally {
    await game.close();
  }
});

test("web server serves player API and gracefully handles missing assets", async t => {
  const dir = tempDir(t, "ws-web-");
  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
  });
  try {
    assert.equal(server.assetsLoaded, false);
    const s1 = await fetch(`${server.url}/api/state`).then(r => r.json()) as {
      opening: { required: boolean };
      location: string;
    };
    assert.equal(s1.opening.required, true);

    const missing = await fetch(`${server.url}/pack/bg/bg02/day.png`);
    assert.equal(missing.status, 404);

    const s2 = await fetch(`${server.url}/api/opening/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "测试", relation: "visitor" } }),
    }).then(r => r.json()) as { opening: { required: boolean }; actors: string[] };
    assert.equal(s2.opening.required, false);
    assert.deepEqual([...s2.actors].sort(), ["由比滨结衣", "雪之下雪乃"]);

    const s3 = await fetch(`${server.url}/api/cue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actorId: "雪之下雪乃", emotion: "smile" }),
    }).then(r => r.json()) as { stage: { actors: { actorId: string; cue: { emotion?: string } }[] } };
    assert.equal(s3.stage.actors.find(a => a.actorId === "雪之下雪乃")?.cue.emotion, "smile");

    const cp = await fetch(`${server.url}/api/saves/checkpoint`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "侍奉部午后" }),
    }).then(r => r.json()) as { saved: { number: number; kind: string }; saves: { worldlines: { entries: unknown[] }[] } };
    assert.equal(cp.saved.kind, "checkpoint");
    assert.equal(cp.saves.worldlines.length, 1);

    const loaded = await fetch(`${server.url}/api/saves/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number: cp.saved.number }),
    }).then(r => r.json()) as { state: { location: string }; saves: { worldlines: { branchCount: number }[] } };
    assert.equal(loaded.state.location, "侍奉部部室");
    assert.equal(loaded.saves.worldlines[0].branchCount, 2);

    const p1 = await fetch(`${server.url}/api/phone/contact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actor: "由比滨结衣" }),
    }).then(r => r.json()) as { contacts: { actor: string; thread: number }[] };
    assert.equal(p1.contacts.length, 1);
    const p2 = await fetch(`${server.url}/api/phone/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ threadId: p1.contacts[0].thread, text: "放学后在部室见" }),
    }).then(r => r.json()) as { histories: Record<number, { text: string }[]> };
    assert.ok(p2.histories[p1.contacts[0].thread].some(m => m.text === "放学后在部室见"));
  } finally {
    await server.close();
  }
});

test("F1 presentation: emotion inference and commit/rollback isolation", () => {
  assert.equal(inferEmotionTag("温和"), "gentle");
  assert.equal(inferEmotionTag("傲娇"), "tsundere");
  assert.equal(inferEmotionTag("半月眼无奈"), "exasperated");
  assert.equal(inferEmotionTag("surprised"), "surprised");
  assert.equal(inferEmotionTag("无特定情绪词"), null);

  const store = createPresentationStore();
  store.stageCandidate("雪之下雪乃", [{ type: "action", text: "合上书。" }, { type: "dialogue", text: "失败回合。" }], "温和");
  store.discardPending();
  const updatedAfterDiscard = store.commitTurn(1, 0, [
    { index: 0, speaker: "雪之下雪乃", text: "另一句", location: "侍奉部部室" },
  ]);
  assert.deepEqual(updatedAfterDiscard, []);
  assert.equal(store.getForSave(1)?.get(0), undefined);
  assert.equal(store.getAutoCues().size, 0);

  store.stageCandidate(
    "雪之下雪乃",
    [
      { type: "action", text: "耳尖微红。" },
      { type: "dialogue", text: "客套话就免了。" },
    ],
    "傲娇",
  );
  const updated = store.commitTurn(1, 1, [
    { index: 0, speaker: null, text: "谢谢你", location: "侍奉部部室" },
    { index: 1, speaker: "雪之下雪乃", text: "客套话就免了。", location: "侍奉部部室" },
  ]);
  assert.deepEqual(updated, ["雪之下雪乃"]);
  assert.equal(store.getForSave(1)?.get(1)?.emotion, "tsundere");
  assert.equal(store.getForSave(1)?.get(1)?.parts.length, 2);
  assert.equal(store.getAutoCues().get("雪之下雪乃")?.emotion, "tsundere");
});

test("F1 hybridStage: segmented action/dialogue playback and auto emotion cue on web server", async t => {
  const dir = tempDir(t, "ws-web-hybrid-");
  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
    hybridStage: true,
  });
  try {
    await fetch(`${server.url}/api/opening/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "比企谷", relation: "member" } }),
    });

    const s1 = await fetch(`${server.url}/api/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "泡红茶和点心辛苦了", recipients: ["雪之下雪乃", "由比滨结衣"] }),
    }).then(r => r.json()) as {
      transcript: { speaker: string | null; text: string; parts?: { type: string; text: string }[]; emotion?: string }[];
      stage: { actors: { actorId: string; cue: { emotion?: string; outfit?: string } }[] };
    };

    const yukinoLine = s1.transcript.find(l => l.speaker === "雪之下雪乃");
    const yuiLine = s1.transcript.find(l => l.speaker === "由比滨结衣");
    assert.ok(yukinoLine?.parts && yukinoLine.parts.length === 4);
    assert.equal(yukinoLine.parts[0].type, "action");
    assert.equal(yukinoLine.parts[1].type, "dialogue");
    assert.equal(yukinoLine.emotion, "gentle");
    assert.equal(yuiLine?.emotion, "happy");
    assert.equal(s1.stage.actors.find(a => a.actorId === "雪之下雪乃")?.cue.emotion, "gentle");
    assert.equal(s1.stage.actors.find(a => a.actorId === "由比滨结衣")?.cue.emotion, "happy");

    // Manual outfit override persists while next turn's auto-emotion updates emotion cleanly
    await fetch(`${server.url}/api/cue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actorId: "雪之下雪乃", outfit: "B", emotion: "angry" }),
    });

    const s2 = await fetch(`${server.url}/api/speak`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "谢谢你们帮忙", recipients: ["雪之下雪乃", "由比滨结衣"] }),
    }).then(r => r.json()) as {
      stage: { actors: { actorId: string; cue: { emotion?: string; outfit?: string } }[] };
    };
    const yukinoCue = s2.stage.actors.find(a => a.actorId === "雪之下雪乃")?.cue;
    assert.equal(yukinoCue?.outfit, "B");
    assert.equal(yukinoCue?.emotion, "serious");
  } finally {
    await server.close();
  }
});

test("F2 runtime-info, SSE speak stream, catch-up, and remote guard", async t => {
  const dir = tempDir(t, "ws-web-f2-");

  await assert.rejects(
    () => startWebServer({ port: 0, host: "127.0.0.1", dataDir: dir, modelsConfigPath: "models.example.json" }),
    /remote_models_require_allow_remote/,
  );

  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
    hybridStage: true,
  });
  try {
    const info = await fetch(`${server.url}/api/runtime-info`).then(r => r.json()) as {
      mode: string;
      protocol: string;
      capabilities: { sseSpeak: boolean; cancelTurn: boolean; catchUp: boolean; hybridPresentation: boolean };
    };
    assert.equal(info.mode, "offline-hybrid");
    assert.equal(info.protocol, "hybrid");
    assert.equal(info.capabilities.sseSpeak, true);
    assert.equal(info.capabilities.cancelTurn, true);
    assert.equal(info.capabilities.catchUp, true);
    assert.equal(info.capabilities.hybridPresentation, true);
    assert.equal("apiKey" in info, false);

    await fetch(`${server.url}/api/opening/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "比企谷", relation: "member" } }),
    });

    const sseText = await fetch(`${server.url}/api/speak/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "泡红茶辛苦了", recipients: ["雪之下雪乃", "由比滨结衣"] }),
    }).then(r => {
      assert.equal(r.status, 200);
      assert.ok(r.headers.get("content-type")?.includes("text/event-stream"));
      return r.text();
    });

    const events = sseText
      .split(/\r?\n\r?\n/)
      .filter(b => b.trim())
      .map(block => {
        const ev = block.match(/^event:\s*(.+)$/m)?.[1]?.trim() ?? "";
        const data = block.match(/^data:\s*(.+)$/m)?.[1]?.trim() ?? "{}";
        return { event: ev, data: JSON.parse(data) as Record<string, unknown> };
      });

    const thinking = events.filter(e => e.event === "thinking");
    const replied = events.filter(e => e.event === "actor_replied");
    const done = events.find(e => e.event === "done");
    assert.equal(thinking.length, 2);
    assert.equal(replied.length, 2);
    assert.ok(done, "SSE stream should end with done event");
    const doneState = done!.data.state as {
      transcript: { speaker: string | null; parts?: unknown[] }[];
      maintenance?: { pending: boolean; errors: string[] };
    };
    assert.ok(doneState.transcript.some(l => l.speaker === "雪之下雪乃" && Array.isArray(l.parts)));
    assert.equal(doneState.maintenance?.pending, false);
    assert.deepEqual(doneState.maintenance?.errors, []);

    const caughtUp = await fetch(`${server.url}/api/catch-up`, { method: "POST" }).then(r => r.json()) as {
      maintenance?: { pending: boolean; errors: string[] };
    };
    assert.equal(caughtUp.maintenance?.pending, false);
  } finally {
    await server.close();
  }
});

test("F2 modelAccess integration: Pi faux hybrid protocol with SSE stream", async t => {
  const dir = tempDir(t, "ws-web-faux-");
  const faux = fauxProvider({ provider: "faux-local", models: [{ id: "faux-stage" }], tokensPerSecond: 100000 });
  faux.setResponses([
    fauxAssistantMessage('<reply><action>轻合书页。</action><dialogue>欢迎回来。</dialogue></reply>'),
    fauxAssistantMessage('<reply><action>笑着挥手。</action><dialogue>呀哈喽！</dialogue></reply>'),
  ]);
  const access = createModelAccess({
    providers: { faux: { provider: faux.provider, mode: "offline" } },
    models: { stage: { provider: "faux", model: "faux-stage", maxTokens: 256, timeoutMs: 5000 } },
    defaultModel: "stage",
  });

  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
    modelAccess: access,
    protocol: "hybrid",
  });
  try {
    const info = await fetch(`${server.url}/api/runtime-info`).then(r => r.json()) as { mode: string; protocol: string };
    assert.equal(info.mode, "model");
    assert.equal(info.protocol, "hybrid");

    await fetch(`${server.url}/api/opening/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "比企谷", relation: "member" } }),
    });

    const sseText = await fetch(`${server.url}/api/speak/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "我来了", recipients: ["雪之下雪乃", "由比滨结衣"] }),
    }).then(r => r.text());

    assert.ok(sseText.includes("event: thinking"));
    assert.ok(sseText.includes("event: done"));
    assert.ok(sseText.includes("欢迎回来。"));
    assert.ok(sseText.includes("轻合书页。"));
  } finally {
    await server.close();
  }
});

test("F3 action interpret/confirm/cancel, capabilities, and today schedule projection", async t => {
  const dir = tempDir(t, "ws-web-f3-");
  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
  });
  try {
    await fetch(`${server.url}/api/opening/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "比企谷", relation: "member" } }),
    });

    const state0 = await fetch(`${server.url}/api/state`).then(r => r.json()) as {
      clock: { second: number };
      today?: { date: string; label: string; activities: { title: string }[] };
    };
    assert.equal(state0.today?.label, "上课日");
    assert.ok(state0.today?.activities.some(a => a.title.includes("侍奉部")));

    const caps = await fetch(`${server.url}/api/capabilities`).then(r => r.json()) as {
      capabilities: { id: string }[];
    };
    assert.ok(caps.capabilities.some(c => c.id === "time.wait"));
    assert.ok(caps.capabilities.some(c => c.id === "navigation.move"));

    // Interpret explicit wait -> confirm -> clock advances by 300s
    const interp1 = await fetch(`${server.url}/api/action/interpret`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: "等5分钟" }),
    }).then(r => r.json()) as {
      kind: string;
      preview?: { id: string; action: { id: string; args: Record<string, string> } };
    };
    assert.equal(interp1.kind, "confirmation");
    assert.equal(interp1.preview?.action.id, "time.wait");
    assert.equal(interp1.preview?.action.args.seconds, "300");

    const confirmed = await fetch(`${server.url}/api/action/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: interp1.preview!.id, recipients: [] }),
    }).then(r => r.json()) as { state: { clock: { second: number } } };
    assert.equal(confirmed.state.clock.second, state0.clock.second + 300);

    // Interpret another wait -> cancel -> clock does not advance
    const interp2 = await fetch(`${server.url}/api/action/interpret`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: "等10分钟" }),
    }).then(r => r.json()) as { kind: string; preview?: { id: string } };
    assert.equal(interp2.kind, "confirmation");

    await fetch(`${server.url}/api/action/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: interp2.preview!.id }),
    });

    const stateAfterCancel = await fetch(`${server.url}/api/state`).then(r => r.json()) as {
      clock: { second: number };
    };
    assert.equal(stateAfterCancel.clock.second, state0.clock.second + 300);
  } finally {
    await server.close();
  }
});

test("F5 full-journey E2E: opening preview, hybrid SSE, action confirm, phone, stickers, save/load, catch-up", async t => {
  const dir = tempDir(t, "ws-web-f5-e2e-");
  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
    hybridStage: true,
  });
  try {
    // 1. Opening preview + confirm
    const preview = await fetch(`${server.url}/api/opening/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "比企谷", relation: "member" } }),
    }).then(r => r.json()) as { preview: { location: string } };
    assert.equal(preview.preview.location, "侍奉部部室");

    const opened = await fetch(`${server.url}/api/opening/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answers: { name: "比企谷", relation: "member" } }),
    }).then(r => r.json()) as { opening: { required: boolean }; location: string; today?: { label: string } };
    assert.equal(opened.opening.required, false);
    assert.equal(opened.location, "侍奉部部室");
    assert.equal(opened.today?.label, "上课日");

    // 2. Hybrid SSE speak with action/dialogue parts & auto emotion
    const sse = await fetch(`${server.url}/api/speak/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "谢谢你们泡的红茶", recipients: ["雪之下雪乃", "由比滨结衣"] }),
    }).then(r => r.text());
    assert.ok(sse.includes("event: thinking"));
    assert.ok(sse.includes("event: done"));

    // 3. Phone & sticker catalog available
    const phone = await fetch(`${server.url}/api/phone`).then(r => r.json()) as {
      available: boolean;
      contacts: { actor: string; thread: number }[];
    };
    assert.equal(phone.available, true);
    assert.ok(phone.contacts.length >= 2);
    const stickers = await fetch(`${server.url}/api/stickers/list`).then(r => r.json()) as {
      actors: string[];
      items: unknown[];
    };
    assert.ok(stickers.actors.length >= 2);

    // 4. Checkpoint save -> wait via action confirm -> reload checkpoint restores earlier clock
    const beforeWait = await fetch(`${server.url}/api/state`).then(r => r.json()) as { clock: { second: number } };
    const cp = await fetch(`${server.url}/api/saves/checkpoint`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "F5书签" }),
    }).then(r => r.json()) as { saved: { number: number } };

    const interp = await fetch(`${server.url}/api/action/interpret`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: "等3分钟" }),
    }).then(r => r.json()) as { kind: string; preview?: { id: string } };
    assert.equal(interp.kind, "confirmation");

    const afterConfirm = await fetch(`${server.url}/api/action/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: interp.preview!.id, recipients: [] }),
    }).then(r => r.json()) as { state: { clock: { second: number } } };
    assert.equal(afterConfirm.state.clock.second, beforeWait.clock.second + 180);

    const loaded = await fetch(`${server.url}/api/saves/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ number: cp.saved.number }),
    }).then(r => r.json()) as { state: { clock: { second: number } } };
    assert.equal(loaded.state.clock.second, beforeWait.clock.second);

    // 5. Catch-up recovery endpoint
    const catchUp = await fetch(`${server.url}/api/catch-up`, { method: "POST" }).then(r => r.json()) as {
      maintenance?: { pending: boolean; errors: string[] };
    };
    assert.equal(catchUp.maintenance?.pending, false);
    assert.deepEqual(catchUp.maintenance?.errors, []);
  } finally {
    await server.close();
  }
});

test("F6 models config center: save, key redaction, clear, and offline connectivity tests for LLM/Jev/Embedding", async t => {
  const dir = tempDir(t, "ws-web-f6-models-");
  const mockTransport: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/chat/completions")) {
      return new Response(JSON.stringify({ model: "mock-chat", choices: [{ message: { content: "OK" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/v1/systemone")) {
      return new Response(JSON.stringify({ model: "jev-1.16.0", answers: { ready: { type: "noul", probability: 0.99 } } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.endsWith("/embeddings")) {
      return new Response(JSON.stringify({ data: [{ embedding: new Array(256).fill(0.1) }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
    modelTestTransport: mockTransport,
  });
  try {
    const initial = await fetch(`${server.url}/api/models/config`).then(r => r.json()) as {
      config: Record<string, unknown>;
      keys: { llm: Record<string, { hasKey: boolean }>; decision: { hasKey: boolean }; embedding: { hasKey: boolean } };
    };
    assert.equal(initial.keys.decision.hasKey, false);
    assert.equal(initial.keys.embedding.hasKey, false);

    // Save config with secret keys; verify secrets never echo back in response
    const nextCfg = structuredClone(initial.config) as {
      embedding: { enabled: boolean; dimensions: number };
      decision: { enabled: boolean };
    };
    nextCfg.decision.enabled = true;
    nextCfg.embedding.enabled = true;
    nextCfg.embedding.dimensions = 256;

    const saveRes = await fetch(`${server.url}/api/models/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        config: nextCfg,
        keys: {
          llm: { main: "sk-secret-llm-12345678" },
          decision: "jev-secret-key-987654",
          embedding: "emb-secret-key-555555",
        },
      }),
    });
    assert.equal(saveRes.status, 200);
    const saveText = await saveRes.text();
    assert.equal(saveText.includes("sk-secret-llm-12345678"), false);
    assert.equal(saveText.includes("jev-secret-key-987654"), false);
    assert.equal(saveText.includes("emb-secret-key-555555"), false);

    const saved = JSON.parse(saveText) as {
      keys: {
        llm: { main: { hasKey: boolean; hint: string } };
        decision: { hasKey: boolean; hint: string };
        embedding: { hasKey: boolean; hint: string };
      };
    };
    assert.equal(saved.keys.llm.main.hasKey, true);
    assert.equal(saved.keys.decision.hasKey, true);
    assert.equal(saved.keys.embedding.hasKey, true);

    // Test all 3 model kinds via mock transport
    const llmTest = await fetch(`${server.url}/api/models/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "llm", preset: "quality" }),
    }).then(r => r.json()) as { ok: boolean; detail: string };
    assert.equal(llmTest.ok, true);
    assert.ok(llmTest.detail.includes("mock-chat"));

    const decTest = await fetch(`${server.url}/api/models/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "decision" }),
    }).then(r => r.json()) as { ok: boolean; detail: string };
    assert.equal(decTest.ok, true);
    assert.ok(decTest.detail.includes("jev-1.16.0"));

    const embTest = await fetch(`${server.url}/api/models/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "embedding" }),
    }).then(r => r.json()) as { ok: boolean; actualDimensions: number };
    assert.equal(embTest.ok, true);
    assert.equal(embTest.actualDimensions, 256);

    // Clear decision key and verify test reports missing key cleanly
    await fetch(`${server.url}/api/models/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: nextCfg, keys: { decision: null } }),
    });
    const afterClear = await fetch(`${server.url}/api/models/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "decision" }),
    }).then(r => r.json()) as { ok: boolean; error?: string };
    assert.equal(afterClear.ok, false);
    assert.ok(afterClear.error?.includes("API Key"));
  } finally {
    await server.close();
  }
});

test("Oregairu opening: date node selection shifts clock/calendar and persists custom-bio", async t => {
  const dir = tempDir(t, "ws-web-oregairu-open-");
  const server = await startWebServer({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    assetsDir: null,
    game2Dir: null,
  });
  try {
    const initial = await fetch(`${server.url}/api/state`).then(r => r.json()) as {
      opening: { required: boolean; dateNodes?: { date: string; title: string }[] };
    };
    assert.equal(initial.opening.required, true);
    assert.ok((initial.opening.dateNodes?.length ?? 0) >= 5);

    const confirmed = await fetch(`${server.url}/api/opening/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        answers: {
          "start-date": "2016-09-05",
          "family-name": "平冢",
          "given-name": "某人",
          appearance: "黑色短发，穿着休闲风衣",
          personality: "温和克制，善于倾听",
          background: "住在千叶市，总武高外聘美术指导",
          "past-experience": "曾担任过大学社团顾问",
        },
      }),
    }).then(r => r.json()) as {
      opening: { required: boolean; current: { answers: Record<string, string> } };
      clock: { date: string };
      today?: { date: string; activities: { title: string }[] };
      inventory?: { location: string; carried: { name: string }[]; nearby: { name: string }[] };
    };
    assert.equal(confirmed.opening.required, false);
    assert.equal(confirmed.clock.date, "2016-09-05");
    assert.equal(confirmed.today?.date, "2016-09-05");
    assert.ok(confirmed.today?.activities.some(a => a.title.includes("文化祭")));
    assert.equal(confirmed.inventory?.location, "侍奉部部室");
    assert.ok(confirmed.inventory?.carried.some(i => i.name.includes("MAX 咖啡")));
    assert.ok(confirmed.inventory?.nearby.some(i => i.name.includes("红茶罐")));
    assert.equal(confirmed.opening.current.answers["family-name"], "平冢");
    assert.equal(confirmed.opening.current.answers["given-name"], "某人");
    assert.equal(confirmed.opening.current.answers.appearance, "黑色短发，穿着休闲风衣");
    assert.equal(confirmed.opening.current.answers.background, "住在千叶市，总武高外聘美术指导");
  } finally {
    await server.close();
  }
});

test("opening accepts paragraph breaks in biography fields only, through preview and confirmation", async t => {
  const server = await startWebServer({
    port: 0, host: "127.0.0.1", dataDir: tempDir(t, "ws-opening-lines-"), assetsDir: null, game2Dir: null,
  });
  try {
    const answers = {
      "start-date": "2016-04-11", "family-name": "测试", "given-name": "某人",
      appearance: "短发\n眼镜", personality: "安静\n\n独立", background: "学生\r\n与家人同住",
      "past-experience": "甲".repeat(150) + "\n" + "乙".repeat(149),
    };
    const post = (path: string, changes: Partial<typeof answers> = {}) =>
      fetch(server.url + "/api/opening/" + path, {
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({answers:{...answers,...changes}}),
      });
    for (const invalid of [{"given-name":"甲\n乙"}, {appearance:"甲\u0000乙"}, {background:"甲".repeat(261)}]) {
      const rejected = await post("preview",invalid);
      assert.match(await rejected.text(),/opening_answers_invalid/);
    }
    const preview = await post("preview");
    assert.ok(preview.ok, await preview.text());
    const review = (mode:string) => fetch(server.url+"/api/opening/review",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({answers,mode}),
    });
    assert.equal((await review("model")).status,502);
    const offline = await (await review("offline")).json() as {profile:string;mode:string};
    assert.equal(offline.mode,"offline");
    assert.match(offline.profile,/安静/);
    const response = await post("confirm");
    const state = await response.json() as {opening:{required:boolean;current:{answers:Record<string,string>}};clock:{date:string}};
    assert.equal(state.opening.required,false);
    assert.equal(state.clock.date,answers["start-date"]);
    assert.deepEqual(state.opening.current.answers,{...answers,background:"学生\n与家人同住"});
  } finally { await server.close(); }
});

test("live web opening reviews once, stays uncommitted, then persists edited profile and scene",async t=>{
  const dir=tempDir(t,"ws-web-review-");
  const faux=fauxProvider({provider:"faux-opening",models:[{id:"gm"}],tokensPerSecond:100000});
  faux.setResponses([fauxAssistantMessage(JSON.stringify({profile:"与姐姐同住。",scene:"门前传来脚步声。"}))]);
  const access=createModelAccess({
    providers:{faux:{provider:faux.provider,mode:"offline"}},
    models:{stage:{provider:"faux",model:"gm",maxTokens:512,timeoutMs:5000}},defaultModel:"stage",
  });
  const options={port:0,host:"127.0.0.1",dataDir:dir,assetsDir:null,game2Dir:null,modelAccess:access};
  let server=await startWebServer(options);
  try{
    const answers={"family-name":"测试","given-name":"某人","start-date":"2016-04-11",background:"与姐姐同住。"};
    const post=(path:string,values:object)=>fetch(server.url+"/api/opening/"+path,{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({answers,...values}),
    });
    const res=await post("review",{mode:"model"});
    const review=await res.json() as {save:number;profile:string;scene:string;location:string;time:string};
    assert.equal(res.status,200,JSON.stringify(review));
    assert.equal(review.profile,"与姐姐同住。");
    assert.equal(review.scene,"门前传来脚步声。");
    const state=async()=>await (await fetch(server.url+"/api/state")).json() as {
      opening:{required:boolean;current:{answers:Record<string,string>;time:string}};
      transcript:unknown[];location:string;clock:{time:string;day:number};
    };
    assert.equal((await state()).opening.required,true);
    assert.equal((await post("confirm",{save:-1,review})).ok,false);
    assert.equal((await state()).opening.required,true);
    const confirmed=await post("confirm",{save:review.save,review:{...review,profile:"我的修订",scene:"窗边有一杯茶。"}});
    assert.ok(confirmed.ok,await confirmed.text());
    await server.close();
    server=await startWebServer(options);
    const live=await state();
    assert.equal(live.opening.required,false);
    assert.equal(live.opening.current.answers["opening-profile"],"我的修订");
    assert.equal(live.opening.current.answers["opening-scene"],"窗边有一杯茶。");
    assert.equal(live.opening.current.answers.background,answers.background);
    assert.equal(live.location,review.location);
    assert.equal(live.clock.time,live.opening.current.time);
    assert.equal(live.clock.time,review.time);
    assert.equal(live.clock.day,1);
    assert.equal(live.transcript.length,0);
  }finally{await server.close()}
});

test("ordinary gesture gets one character response without inventing player speech; persists on reload",async t=>{
  const dataDir=tempDir(t,"ws-ambient-");
  const faux=fauxProvider({provider:"ambient-test",models:[{id:"scene"}],tokensPerSecond:100000});
  faux.setResponses([{actor:"平冢静"},{capability:"dialogue.speak.v1",args:{text:"请进。"}}].map(r=>fauxAssistantMessage(JSON.stringify(r))));
  const access=createModelAccess({
    providers:{local:{provider:faux.provider,mode:"offline"}},
    models:{base:{provider:"local",model:"scene",timeoutMs:5000}},defaultModel:"base",
  });
  const options={port:0,host:"127.0.0.1",dataDir,assetsDir:null,game2Dir:null,modelAccess:access};
  let server=await startWebServer(options);
  try{
    const request=async(path:string,body?:object)=>{
      const res=await fetch(server.url+"/api/"+path,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:undefined);
      const state=await res.json() as {save:{number:number};transcript:{speaker:string|null;text:string}[]};
      assert.equal(res.status,200,JSON.stringify(state).slice(0,120));
      return state;
    };
    const save=(await request("state")).save.number;
    await request("opening/confirm",{save,answers:{"family-name":"测试","given-name":"某人","start-date":"2016-04-11"},
      review:{location:"职员室",profile:"学生",scene:"门口。",relationships:[]}});
    const state=await request("wait",{seconds:5,narration:true,action:"敲门"});
    assert.deepEqual(state.transcript.map(l=>[l.speaker,l.text]),[["平冢静","请进。"]]);
    assert.equal(faux.state.callCount,2);
    await server.close();
    server=await startWebServer(options);
    assert.deepEqual((await request("state")).transcript,state.transcript);
    assert.equal(faux.state.callCount,2);
  }finally{await server.close();}
});
