import { planActivityDuration } from "../src/adapters/activity-clock.ts";
import type { GroupRequest } from "../src/sdk/services/atomic-group.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { openPlayerWorld } from "../src/adapters/player-world.ts";
import { cif04Campus } from "../src/worlds/cif04-campus.ts";
import { withCharacterState } from "../src/worlds/character-state.ts";
import { withContinuousGroupDialogue } from "../src/worlds/declared-action-campus.ts";
import { piCharacterDecision } from "../src/plugins/decision-pi/index.ts";
import { mockTypedDecision } from "../src/plugins/typed-decision-mock/index.ts";
import type { WorldProfile } from "../src/sdk/index.ts";
import { CHARACTER_REPLY_V1, CHARACTER_STATE_CHANGED, CHARACTER_STATE_SOURCE, UPDATE_CHARACTER_STATE,
  parseStateDelta, type CharacterReplyV1 } from "../src/sdk/services/character-state.ts";
import { DAILY_GENERATOR_V3, COGNITION_REVIEW_V4, IDENTITY_AUDIT_V3 } from "../src/sdk/services/event-consumers.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../src/sdk/services/evidence-events.ts";
import type { ContextSourceV1 } from "../src/sdk/services/context.ts";
import { DECISION_V1 } from "../src/sdk/services/turn.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../src/sdk/services/world-clock.ts";

type Entry = WorldProfile["plugins"][number];
type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
const actor = "同桌", peer = "班长";
const first = { name: "甲", relationship: "new-student", "private-note": "班长备注" };
const choice = { capability: "dialogue.speak.v1", args: { text: "好的，等会儿再聊。" } };
const say = (changes: unknown) => fauxAssistantMessage(JSON.stringify({ ...choice, changes }));
const now = (game: Game) => game.host.service<WorldClockV1>(WORLD_CLOCK_V1)!.view().second;
const source = (game: Game) => game.host.service<ContextSourceV1>(CHARACTER_STATE_SOURCE)!;
const view = (game: Game, id = actor) => source(game).read({ scope: "actor", actorId: id,
  visibleCharacterIds: [actor, peer], location: "教室", playerText: "" })[0]?.text ?? "";
const wait = (game: Game, seconds: number) => game.explicit({ id: "time.wait", args: { seconds: String(seconds) } });
function provider(id: string, key: string, service: object): Entry {
  return { module: { id, version: "1", inject: [], provides: [key], apply(ctx) { ctx.provide(key, service); } }, config: null };
}
function fixture(custom?: Entry) {
  const faux = fauxProvider({ provider: "state-fixture", models: [{ id: "offline" }], tokensPerSecond: 100000 });
  const decision = custom ?? { module: piCharacterDecision({ provider: faux.provider, mode: "offline" }),
    config: { provider: faux.provider.id, model: "offline", mode: "offline" } };
  const base = cif04Campus(decision, { module: mockTypedDecision(() => { throw Error("unexpected"); }), config: null },
    provider("diary", DAILY_GENERATOR_V3, { fits: () => true, async generate() { return { entries: [], summary: "" }; } }),
    provider("review", COGNITION_REVIEW_V4, { async assess() { return { l2: { impacts: [], knowledge: [] }, identityImpacts: [] }; },
      async revise() { return []; }, async proposeIdentityBatch() { return []; } }),
    provider("audit", IDENTITY_AUDIT_V3, { async auditBatch() { throw Error("unexpected"); } }));
  return { base, faux };
}
function replacement(reply: CharacterReplyV1["reply"]): Entry {
  return { module: { id: "other-decision", version: "2.1.0", inject: [], provides: [DECISION_V1, CHARACTER_REPLY_V1],
    apply(ctx) {
      ctx.provide(DECISION_V1, { async decide() { return choice; } });
      ctx.provide(CHARACTER_REPLY_V1, { reply } satisfies CharacterReplyV1);
    } }, config: null };
}

test("private speech state: one Pi call, game-time expiry, save/reopen, paused plan resumes then clears", async t => {
  const dir = mkdtempSync(join(tmpdir(), "ws-current-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "state.sqlite");
  const { base, faux } = fixture(), world = withCharacterState(base);
  const game = await openPlayerWorld(world, path);
  let saved = "";
  try {
    await game.opening!.confirm(first);
    assert.equal(view(game), "");
    faux.setResponses([say({ emotion: { text: "尚有不满", ttlSeconds: 120 },
      plan: { text: "看完第三章", phase: "paused" }, goal: { text: "找个安静角落" } })]);
    const result = await game.speak("先聊一会吧", [actor]);
    assert.equal(faux.state.callCount, 1);
    assert.doesNotMatch(JSON.stringify(result), /尚有不满|第三章|安静角落/);
    assert.equal(game.host.service<EventEvidenceV2>(EVIDENCE_V2)!.supports(CHARACTER_STATE_CHANGED), false);
    assert.doesNotMatch(JSON.stringify(game.host.service<EventEvidenceV2>(EVIDENCE_V2)!.read(actor)), /第三章/);
    assert.match(view(game), /尚有不满/);
    assert.equal(view(game, peer), "");
    await wait(game, 119);
    assert.match(view(game), /"remainingSeconds":1/);
    await wait(game, 1);
    assert.doesNotMatch(view(game), /尚有不满/);
    await wait(game, 57600);
    saved = view(game);
    assert.match(saved, /paused/);
    assert.match(saved, /"elapsedSeconds":57720/);
    assert.equal(faux.state.callCount, 1);
  } finally { await game.close(); }
  const before = readFileSync(path);
  await assert.rejects(openPlayerWorld(base, path), /composition_incompatible/);
  assert.deepEqual(readFileSync(path), before);
  const reopened = await openPlayerWorld(world, path);
  try {
    assert.equal(view(reopened), saved);
    let sent = "";
    faux.setResponses([ctx => {
      sent = JSON.stringify(ctx.messages);
      return say({ plan: { phase: "active", text: "看完第三章" }, goal: null });
    }, say({}), say({ plan: null })]);
    await reopened.speak("继续吧", [actor]);
    assert.match(sent, /第三章/);
    assert.match(sent, /paused/);
    assert.doesNotMatch(sent, /尚有不满/);
    assert.match(view(reopened), /active/);
    assert.doesNotMatch(view(reopened), /安静角落/);
    const changes = () => reopened.host.history().filter(e => e.type === CHARACTER_STATE_CHANGED).length;
    await reopened.speak("好", [actor]);
    assert.equal(changes(), 2);
    await reopened.speak("看完了吗", [actor]);
    assert.equal(view(reopened), "");
    assert.equal(changes(), 3);
  } finally { await reopened.close(); }
});

test("private speech state: group drafts carry only spoken lines, each actor sees their own changes", async () => {
  const { base, faux } = fixture();
  const game = await openPlayerWorld(withCharacterState(withContinuousGroupDialogue(base)));
  const sent: string[] = [];
  try {
    await game.opening!.confirm(first);
    faux.setResponses([0, 1, 2, 3].map(i => ctx => {
      sent.push(JSON.stringify(ctx.messages));
      return say(i < 2 ? { emotion: { text: i ? "秘密乙" : "秘密甲" } } : {});
    }));
    await game.speak("早上好", [actor, peer]);
    await game.speak("等下见", [actor, peer]);
    assert.match(sent[1], /等会儿再聊/);
    assert.doesNotMatch(sent[1], /秘密甲/);
    assert.match(sent[2], /秘密甲/);
    assert.doesNotMatch(sent[2], /秘密乙/);
    assert.match(sent[3], /秘密乙/);
    assert.doesNotMatch(sent[3], /秘密甲/);
    assert.deepEqual(source(game).read({ scope: "public" }), []);
    assert.equal(game.host.history().filter(e => e.type === CHARACTER_STATE_CHANGED).length, 1);
  } finally { await game.close(); }
});

test("private speech state: malformed proposals and failed settlement roll back speech and elapsed time", async () => {
  const { base, faux } = fixture();
  const game = await openPlayerWorld(withCharacterState(base));
  try {
    await game.opening!.confirm(first);
    await game.activateCharacter!(actor);
    const before = game.host.history(), second = now(game);
    for (const changes of [{ actor: peer }, { plan: { text: "越权", phase: "completed" } },
        { body: { text: "过期溢出", ttlSeconds: Number.MAX_SAFE_INTEGER } }]) {
      faux.setResponses([say(changes)]);
      await assert.rejects(game.speak("你好", [actor]));
      assert.equal(now(game), second);
      assert.deepEqual(game.host.history(), before);
      assert.equal(view(game), "");
    }
    faux.setResponses([say({ need: { text: "独处" } })]);
    await game.speak("重试", [actor]);
    assert.match(view(game), /独处/);
    assert.throws(() => game.host.execute({ id: "manual", type: UPDATE_CHARACTER_STATE, payload: {} }), /command_unavailable/);
  } finally { await game.close(); }
});

test("private speech state: independent provider, omission, missing service and cancelled reply", async () => {
  const cancel = new AbortController();
  let abort = true;
  const { base } = fixture(replacement(async () => {
    if (abort) cancel.abort();
    return { choice, changes: { attention: { text: "身边的书架" } } };
  }));
  const old = await openPlayerWorld(base);
  try {
    await old.opening!.confirm(first);
    await old.speak("旧组合", [actor]);
    assert.equal(old.host.service(CHARACTER_STATE_SOURCE), undefined);
  } finally { await old.close(); }
  const world = withCharacterState(base);
  await assert.rejects(openPlayerWorld({ ...world, plugins: world.plugins.filter(p => p.module.id !== "character-state") }), /plugin_dependency_missing/);
  const game = await openPlayerWorld(world);
  try {
    await game.opening!.confirm(first);
    await game.activateCharacter!(actor);
    const before = game.host.history();
    await assert.rejects(game.speak("取消", [actor], cancel.signal));
    assert.deepEqual(game.host.history(), before);
    abort = false;
    await game.speak("再试", [actor]);
    assert.match(view(game), /身边的书架/);
  } finally { await game.close(); }
});

test("private speech state: reject arbitrary fields, invalid durations and ambiguous plans", () => {
  for (const value of [null, [], { mood: 0 }, { plan: { text: "读书" } }, { intention: { text: "x", actor: peer } },
    { goal: { text: "x".repeat(241) } }, { attention: { text: " " } }, { emotion: { text: "x", ttlSeconds: 0 } }]) {
    assert.throws(() => parseStateDelta(value), /character_state_invalid/);
  }
});

test("private speech state: departure preserves attention, stale reply cannot overwrite it", async () => {
  let enter!: () => void, release!: () => void;
  const pending = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let firstTurn = true;
  const { base } = fixture(replacement(async () => {
    if (firstTurn) {
      firstTurn = false;
      return { choice, changes: { attention: { text: "等人归还笔记" } } };
    }
    enter();
    await gate;
    return { choice, changes: { attention: null } };
  }));
  const original = withCharacterState(base);
  const world = { ...original, plugins: original.plugins.map(p => p.module.id === "character-state"
    ? { ...p, module: { ...p.module, version: "1.0.1" } } : p) };
  const game = await openPlayerWorld(world);
  try {
    await game.opening!.confirm(first);
    await game.speak("我去一下图书馆", [actor]);
    for (const destination of ["图书馆", "教室"]) {
      await game.explicit({ id: "navigation.move", args: { destination } });
      await game.explicit({ id: "time.continue", args: {} });
    }
    assert.match(view(game), /等人归还笔记/);
    assert.match(view(game), /"elapsedSeconds":70/);
    const reply = game.speak("回来了", [actor]);
    await pending;
    game.host.execute({ id: "test:advance", type: "clock.advance", payload: { seconds: 1 } });
    const afterAdvance = game.host.history();
    release();
    await assert.rejects(reply, /player_action_stale/);
    assert.deepEqual(game.host.history(), afterAdvance);
    assert.match(view(game), /等人归还笔记/);
  } finally { release(); await game.close(); }
});

test("private speech state: owner checks actual speakers, group replay never applies a second patch", async () => {
  const { base } = fixture();
  const game = await openPlayerWorld(withCharacterState(base));
  try {
    await game.opening!.confirm(first);
    await game.activateCharacter!(actor);
    const { host } = game;
    const request: GroupRequest = { id: "joint-state", steps: [
      { type: "talk.respond", mode: "prepared", payload: { actor, text: "继续" } },
      ...planActivityDuration(host, 5, 5).steps,
      { type: UPDATE_CHARACTER_STATE, mode: "prepared", payload: { actors: [actor], before: 0 } },
    ] };
    const candidates = [{ text: "好" }, null, [{ intention: { text: "整理资料" } }]];
    const wrong = structuredClone(request);
    wrong.steps.at(-1)!.payload = { actors: [peer], before: 0 };
    const invalid = host.prepareGroup(wrong);
    assert.equal(invalid.kind, "ready");
    const before = host.history();
    assert.throws(() => host.executeGroup(invalid.ticket, candidates), /character_state_invalid/);
    assert.deepEqual(host.history(), before);
    const valid = host.prepareGroup(request);
    assert.equal(valid.kind, "ready");
    const receipt = host.executeGroup(valid.ticket, candidates);
    const committed = host.history();
    assert.deepEqual(host.prepareGroup(request), { kind: "committed", receipt });
    assert.deepEqual(host.history(), committed);
    assert.match(view(game), /整理资料/);
    assert.equal(view(game, peer), "");
  } finally { await game.close(); }
});
