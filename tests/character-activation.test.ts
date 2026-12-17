import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { piCharacterInitializer } from "../src/plugins/decision-pi/character-initializer.ts";
import { eventIdentityCif } from "../src/plugins/character-cif/evolution.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import { object, type PluginModule, type WorldProfile } from "../src/sdk/index.ts";
import {
  CHARACTER_INITIALIZER_V1, CIF_ACTIVATION_V1, CIF_INITIALIZE,
  type CharacterInitializerV1, type CifActivationV1,
} from "../src/sdk/services/character-activation.ts";
import { CONTEXT_V1, type ContextV1, type ContextSourceV1 } from "../src/sdk/services/context.ts";
import {
  COGNITION_CHECK_V4, COGNITION_REVIEW_V4, DAILY_GENERATOR_V3, DAILY_MEMORY_V3, IDENTITY_AUDIT_V3,
  type EventCognitionCheck, type EventCognitionReview, type EventDailyGenerator, type EventDailyMemory, type EventIdentityAuditor,
} from "../src/sdk/services/event-consumers.ts";
import { DECISION_V1, type DecisionV1 } from "../src/sdk/services/turn.ts";
import { characterActivationCampus } from "../src/worlds/character-activation-campus.ts";
import { cif04Campus, withCif04, campusProfiles04 } from "../src/worlds/cif04-campus.ts";
import { COGNITION_SOURCE } from "../src/plugins/character-cif/index.ts";

type Entry = WorldProfile["plugins"][number];
type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const actor = "同桌";
const secret = "请班长单独联系我的家人";
const start = (game: Game, relationship = "old-friend") =>
  game.opening!.confirm({ name: "新生甲", relationship, "private-note": secret });
const activation = (game: Game) => game.host.service<CifActivationV1>(CIF_ACTIVATION_V1)!;
const cognition = (game: Game) => game.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!;
const playerView = (game: Game) => cognition(game).read(actor).find(target => target.id === "social-player");
const events = (game: Game, type: string) => game.host.history().filter(event => event.type === type);

function provider<T>(id: string, service: string, value: T): Entry {
  return { module: { id, version: "1.0.0", inject: [], provides: [service], apply(ctx) { ctx.provide(service, value); } }, config: null };
}

const interpreter: Entry = { module: mockTypedDecision(() => { throw Error("explicit_only"); }), config: null };
const generator = provider("activation-memory-fixture", DAILY_GENERATOR_V3, {
  fits: () => true,
  async generate(brief) {
    return { summary: brief.evidence.length ? "校园交谈" : "", entries: brief.evidence.map(item => ({
      content: "和新同学交谈。", importance: 0.8, emotions: [], cues: [], evidenceIds: [item.id],
    })) };
  },
} satisfies EventDailyGenerator);
const reviewer = provider("activation-review-fixture", COGNITION_REVIEW_V4, {
  async assess(brief) {
    const evidence = brief.actorId === actor ? brief.evidence.filter(item => item.sourceType === "talk.spoke") : [];
    const impacts = evidence.length >= 2 ? ["rapport", "reliability"].map((groupId, index) => ({
      targetId: "social-player", groupId, evidenceId: evidence[index].id, direction: "oppose" as const,
      diagnosticity: 1, credibility: 1, novelty: 1, reason: "两次独立互动。",
    })) : [];
    return { l2: { impacts, knowledge: [] }, identityImpacts: [] };
  },
  async revise(eligible) { return eligible.map(item => ({ targetId: item.target.id, text: "我发现这位同学愿意主动帮忙。" })); },
  async proposeIdentityBatch() { return []; },
} satisfies EventCognitionReview);
const auditor = provider("activation-audit-fixture", IDENTITY_AUDIT_V3, {
  async auditBatch() { throw Error("unexpected_identity_audit"); },
} satisfies EventIdentityAuditor);

function campus(initializer?: Entry, inspect?: (prompt: string) => void) {
  const decision: PluginModule = {
    id: "activation-test-decision", version: "1.0.0", inject: [CONTEXT_V1], provides: [DECISION_V1],
    apply(ctx) {
      const context = ctx.get(CONTEXT_V1) as ContextV1;
      ctx.provide(DECISION_V1, { async decide(observation, actions) {
        const prompt = context.build(observation, actions).prompt;
        inspect?.(prompt);
        return { capability: actions[0].id, args: { text: "要不要我帮你腾出一点桌面？" } };
      } } satisfies DecisionV1);
    },
  };
  return characterActivationCampus({ module: decision, config: null }, interpreter, generator, reviewer, auditor, initializer);
}

test("first dialogue initializes the chosen opening's CIF once and resumes the same SQLite profile", async t => {
  const dir = mkdtempSync(join(tmpdir(), "worldseed-activation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const relationship of ["old-friend", "new-student"]) {
    const old = relationship === "old-friend";
    let seen = "";
    const profile = campus(undefined, prompt => { seen = prompt; });
    const path = join(dir, relationship + ".sqlite");
    const game = await openPlayerWorld(profile, path);
    try {
      assert.equal(activation(game).status(actor), "pending");
      await assert.rejects(game.activateCharacter!(actor), /opening_required/);
      await start(game, relationship);
      assert.equal(activation(game).status(actor), "pending");
      await assert.rejects(game.speak("你好", ["管理员"]), /dialogue_recipient_required/);
      assert.equal(events(game, "cognition.initialized").length, 0);
      await game.speak("还记得旧书义卖吗？", [actor]);
      assert.equal(activation(game).status(actor), "ready");
      const [init] = events(game, "cognition.initialized");
      assert.ok(init.sequence < events(game, "talk.spoke")[0].sequence);
      assert.equal(object(object(init.payload).actor).activatedAt, "2025-04-08T08:00:00");
      assert.doesNotMatch(seen, /语气例句|initial-lore-offer-help/);
      assert.equal(seen.includes("一起整理过旧书义卖"), old);
      assert.equal(seen.includes("新生甲"), old);
      assert.equal(seen.includes(secret), false);
      assert.match(playerView(game)!.text, old ? /以前认识/ : /第一次见到/);
    } finally { await game.close(); }

    const reopened = await openPlayerWorld(profile, path);
    try {
      assert.equal(activation(reopened).status(actor), "ready");
      assert.equal(await reopened.activateCharacter!(actor), false);
      await reopened.speak("你好", [actor]);
      assert.equal(events(reopened, "cognition.initialized").length, 1);
      await reopened.explicit({ id: "time.wait", args: { seconds: "57600" } });
      assert.equal(playerView(reopened)!.version, 2);
      assert.match(playerView(reopened)!.text, /主动帮忙/);
      assert.ok(reopened.host.service<EventDailyMemory>(DAILY_MEMORY_V3)!.read(actor)[0].entries.length > 0);
      assert.equal(events(reopened, "cognition.initialized").length, 1);
    } finally { await reopened.close(); }
  }
});

test("awaiting activation uses only eligible materials; invalid references and cancelled candidates can be retried", async () => {
  let mode: "forged" | "cancelled" | "valid" = "forged";
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const initializer = provider("activation-fixture", CHARACTER_INITIALIZER_V1, {
    async generate(brief) {
      if (mode === "forged") {
        assert.ok(brief.materials.every(item => item.id !== "lore-after-school"));
        return { selectedIds: ["lore-after-school"], playerView: null };
      }
      if (mode === "cancelled") {
        entered();
        await new Promise<void>(resolve => { release = resolve; });
      }
      return { selectedIds: brief.materials.map(item => item.id), playerView: null };
    },
  } satisfies CharacterInitializerV1);
  const profile = campus(initializer);
  const game = await openPlayerWorld({ ...profile, plugins: profile.plugins.map(entry => {
    if (entry.module.id !== "character-activation-materials") return entry;
    const rows = object(entry.config).rows;
    assert.ok(Array.isArray(rows));
    return { ...entry, config: { rows: [...rows, {
      id: "after-school", actorId: actor, kind: "interpretation",
      availableFrom: "2025-04-08T16:00:00", text: "同学们放学后可能更有空交流。",
    }] } };
  }) });
  try {
    await start(game);
    await assert.rejects(game.speak("你好", [actor]), /cif_initialization_invalid/);
    assert.equal(activation(game).status(actor), "pending");
    assert.equal(events(game, "talk.spoke").length, 0);
    assert.throws(() => game.host.execute({ id: "manual", type: CIF_INITIALIZE, payload: { actorId: actor } }), /command_unavailable/);
    mode = "cancelled";
    const cancel = new AbortController();
    const action = game.speak("你好", [actor], cancel.signal);
    await waiting;
    cancel.abort();
    await assert.rejects(action, /abort/i);
    release();
    assert.equal(activation(game).status(actor), "pending");
    assert.equal(events(game, "cognition.initialized").length, 0);

    mode = "valid";
    await game.explicit({ id: "navigation.move", args: { destination: "图书馆" } });
    await game.explicit({ id: "time.continue", args: {} });
    await game.explicit({ id: "time.wait", args: { seconds: "28800" } });
    assert.equal(await game.activateCharacter!(actor), true);
    assert.equal(events(game, "talk.spoke").length, 0);
    const [init] = events(game, "cognition.initialized");
    const entries = object(object(init.payload).actor).entries as { id: string }[];
    assert.ok(entries.some(entry => entry.id === "initial-lore-after-school"));
  } finally { await game.close(); }
});

test("a world change during candidate generation fences the stale draft", async () => {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const initializer = provider("activation-stale-fixture", CHARACTER_INITIALIZER_V1, {
    async generate(brief) {
      entered();
      await new Promise<void>(resolve => { release = resolve; });
      return { selectedIds: brief.materials.map(item => item.id), playerView: null };
    },
  } satisfies CharacterInitializerV1);
  const game = await openPlayerWorld(campus(initializer));
  try {
    await start(game);
    const action = game.speak("你好", [actor]);
    await waiting;
    game.host.execute({ id: "fixture:advance-during-initialization", type: "clock.advance", payload: { seconds: 1 } });
    release();
    await assert.rejects(action, /prepared_stale/);
    assert.equal(activation(game).status(actor), "pending");
    assert.equal(events(game, "talk.spoke").length, 0);
    assert.equal(events(game, "cognition.initialized").length, 0);
  } finally { await game.close(); }
});

test("Pi candidate provider is replaceable and receives only the targeted role's material", async () => {
  const faux = fauxProvider({ provider: "activation-pi-fixture", models: [{ id: "fixture" }], tokensPerSecond: 100000 });
  let calls = 0;
  faux.setResponses([ctx => {
    calls++;
    const text = String(ctx.messages[0].content);
    assert.ok(!text.includes(secret) && !text.includes("新生甲") && !text.includes("book-fair"));
    const payload = JSON.parse(text);
    assert.equal(payload.actorId, actor);
    assert.deepEqual(payload.materials.map((item: { kind: string }) => item.kind), ["opening"]);
    return fauxAssistantMessage(JSON.stringify({
      selectedIds: ["opening-0"], playerView: { text: "我想先了解这位新同学。", sourceIds: ["opening-0"] },
    }));
  }]);
  const profile = campus({ module: piCharacterInitializer({ provider: faux.provider, mode: "offline" }),
    config: { provider: faux.provider.id, model: "fixture", mode: "offline" } });
  const game = await openPlayerWorld(profile);
  try {
    await start(game, "new-student");
    await game.speak("初次见面", [actor]);
    assert.equal(playerView(game)?.text, "我想先了解这位新同学。");
    await game.speak("再说一句", [actor]);
    assert.equal(calls, 1);
  } finally { await game.close(); }
});

test("CIF 0.4 respects activation, keeps daily memory free of style, and projects revised relationships after reload", async t => {
  const dir = mkdtempSync(join(tmpdir(), "worldseed-cif04-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "activation.sqlite");
  let seen = "";
  const base = campus(undefined, prompt => { seen = prompt; });
  const decision = base.plugins.find(p => p.module.provides.includes(DECISION_V1))!;
  let planned = false;
  const memory = provider("cif04-memory", DAILY_GENERATOR_V3, {
    fits: () => true,
    async generate(brief) {
      if (brief.actorId === actor) {
        planned = true;
        assert.doesNotMatch(JSON.stringify(brief.cognition), /措辞轻快|手写书签/);
      }
      return { summary: "", entries: [] };
    },
  } satisfies EventDailyGenerator);
  const world = cif04Campus(decision, interpreter, memory, reviewer, auditor);
  const query = { scope: "actor" as const, actorId: actor, location: "教室", visibleCharacterIds: [actor], playerText: "旧书" };
  const read = (g: Game) => g.host.service<ContextSourceV1>(COGNITION_SOURCE)!.read(query);
  const game = await openPlayerWorld(world, path);
  try {
    await start(game);
    assert.deepEqual(read(game), []);
    assert.doesNotMatch(JSON.stringify(activation(game).brief(actor)), /措辞轻快|手写书签/);
    await game.speak("旧书呢？", [actor]);
    assert.match(seen, /手写书签/);
    assert.ok(!seen.includes(secret));
    await game.speak("你好", [actor]);
    assert.doesNotMatch(seen, /手写书签/);
    await game.explicit({ id: "time.wait", args: { seconds: "57600" } });
    assert.equal(planned, true);
    assert.equal(playerView(game)!.version, 2);
  } finally { await game.close(); }
  const reopened = await openPlayerWorld(world, path);
  try {
    const social = read(reopened).find(row => row.id === "social-player")!;
    assert.equal(social.revision, "2");
    assert.match(social.text, /关系与姿态.*主动帮忙/);
    assert.ok(read(reopened).some(row => row.id === "cif04.leisure"));
    assert.equal(events(reopened, "cognition.initialized").length, 1);
  } finally { await reopened.close(); }
  const original = join(dir, "original.sqlite");
  const old = await openPlayerWorld(base, original);
  try { await start(old); } finally { await old.close(); }
  const before = readFileSync(original);
  await assert.rejects(openPlayerWorld(withCif04(base, campusProfiles04), original), /composition_incompatible/);
  assert.deepEqual(readFileSync(original), before);
  const restored = await openPlayerWorld(base, original);
  await restored.close();
});

test("CIF 0.4 works in a cold-replaced event profile without deferred initialization", async () => {
  const base = campus();
  const profile = withCif04({ ...base, plugins: base.plugins
    .filter(p => !p.module.provides.includes(CHARACTER_INITIALIZER_V1))
    .map(p => p.module.provides.includes(CIF_ACTIVATION_V1) ?
      { ...p, module: { ...eventIdentityCif, version: "6.1.0" } } : p) }, campusProfiles04);
  const game = await openPlayerWorld(profile);
  try {
    await start(game);
    assert.equal(game.activateCharacter, undefined);
    const rows = game.host.service<ContextSourceV1>(COGNITION_SOURCE)!.read({
      scope: "actor", actorId: actor, location: "教室", visibleCharacterIds: [actor], playerText: "借书",
    });
    assert.ok(rows.some(r => r.id === "cif04.catalog"));
    assert.equal(events(game, "cognition.initialized").length, 0);
  } finally { await game.close(); }
});

test("missing initializer rejects the opted-in profile and CIF can play without activation", async () => {
  const profile = campus();
  const omitted = profile.plugins.filter(entry => !entry.module.provides.includes(CHARACTER_INITIALIZER_V1));
  await assert.rejects(openPlayerWorld({ ...profile, plugins: omitted }), /character_initializer_missing/);
  const legacy = await openPlayerWorld({ ...profile, plugins: omitted.map(entry =>
    entry.module.provides.includes(CIF_ACTIVATION_V1) ? { ...entry, module: eventIdentityCif } : entry) });
  try {
    await start(legacy);
    await legacy.speak("你好", [actor]);
    assert.equal(legacy.activateCharacter, undefined);
    assert.equal(events(legacy, "cognition.initialized").length, 0);
    assert.equal(events(legacy, "talk.spoke").length, 1);
  } finally { await legacy.close(); }
});
