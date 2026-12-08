import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "../src/host/boot.ts";
import { catchUpEvidence, openEvidenceWorld, runEvidenceTurn } from "../src/adapters/evidence.ts";
import { evidenceCampus } from "../src/worlds/evidence-campus.ts";
import { agentCampus } from "../src/worlds/agent-campus.ts";
import { evidenceStore } from "../src/plugins/evidence/index.ts";
import { dialogueEvidence, DIALOGUE_EVIDENCE_PROJECTOR } from "../src/plugins/evidence-dialogue/index.ts";
import { EVIDENCE_DELIVER, EVIDENCE_V1, type EvidenceProjectorV1, type EvidenceV1 } from "../src/sdk/services/evidence.ts";
import { DECISION_V1, TURN_V1, type DecisionV1, type TurnV1 } from "../src/sdk/services/turn.ts";
import { DOMAIN_REGISTRY, domainRegistry, object, string, type PluginModule } from "../src/sdk/index.ts";

const rule: PluginModule = { id: "evidence-test-decision", version: "1", inject: [], provides: [DECISION_V1], apply(ctx) {
  const service: DecisionV1 = { async decide() { return { capability: "dialogue.speak.v1", args: { text: "我昨天和管理员一起吃饭了。" } }; } };
  ctx.provide(DECISION_V1, service);
} };
const profile = () => evidenceCampus({ module: rule, config: null });
const read = (host: Awaited<ReturnType<typeof boot>>) => host.service<EvidenceV1>(EVIDENCE_V1)!;
const turn = (host: Awaited<ReturnType<typeof boot>>) => host.service<TurnV1>(TURN_V1)!;
const talk = (id: string, character = "同桌") => ({ id, type: "talk.say", payload: { character, text: "你好" } });
const move = { id: "move", type: "move.go", payload: { destination: "图书馆" } };

test("committed audience, not current location or claimed facts, determines each actor's evidence", async () => {
  const host = await boot(profile());
  try {
    const result = await runEvidenceTurn(host, turn(host), { id: "claim", actors: ["同桌"], text: "你昨天做了什么？" });
    assert.equal(result.turn.failure, undefined); assert.deepEqual(result.evidence, { processed: 1, remaining: 0 });
    const source = result.turn.receipts[0].events[0];
    const desk = read(host).read("同桌"), monitor = read(host).read("班长");
    assert.equal(desk.length, 2); assert.equal(monitor.length, 2); assert.deepEqual(read(host).read("管理员"), []);
    assert.ok(desk.every(r => r.recipientId === "同桌" && r.sourceSequence === source.sequence && r.sourceCommandId === source.commandId && r.kind === "utterance"));
    assert.ok(monitor.some(r => r.speaker.kind === "actor" && r.speaker.actorId === "同桌" && r.text.includes("一起吃饭")));
    assert.notEqual(desk[0].id, monitor[0].id);
    // Commit another classroom event but leave before evidence delivery.
    const beforeMove = host.execute(talk("second")); host.execute(move);
    assert.equal(catchUpEvidence(host).processed, 1);
    assert.ok(read(host).read("班长").some(r => r.sourceSequence === beforeMove.revision));
    assert.deepEqual(read(host).read("管理员"), []);
    host.execute(talk("library", "管理员")); catchUpEvidence(host);
    assert.equal(read(host).read("管理员").length, 2); assert.equal(read(host).read("班长").length, 4);
    assert.deepEqual(catchUpEvidence(host), { processed: 0, remaining: 0 });
    assert.equal(host.history().filter(e => e.type === "talk.spoke").length, 3);
    assert.equal(host.history().filter(e => e.type === "evidence.delivered").length, 3);
    const copy = read(host).read("同桌"); copy[0].text = "mutated"; assert.notEqual(read(host).read("同桌")[0].text, "mutated");
  } finally { await host.close(); }
});

test("SQLite recovery resumes undelivered facts with stable cursor, bounded batches and no duplicates", async () => {
  const dir = mkdtempSync(join(tmpdir(), "world-seed-evidence-"));
  try {
    const path = join(dir, "world.sqlite"), first = await boot(profile(), path);
    let sourceSeq: number;
    try {
      first.execute(talk("one")); first.execute(talk("two"));
      const batch = catchUpEvidence(first, 1); assert.deepEqual(batch, { processed: 1, remaining: 1 });
      sourceSeq = first.history().filter(e => e.type === "talk.spoke")[1].sequence;
      assert.equal(read(first).read("同桌").length, 2);
      // Simulated interruption after the world commit and before the second delivery.
    } finally { await first.close(); }
    const reopened = await openEvidenceWorld(profile(), path);
    try {
      assert.deepEqual(reopened.evidence, { processed: 1, remaining: 0 });
      assert.equal(read(reopened.host).cursor(), sourceSeq!);
      assert.equal(read(reopened.host).read("同桌").length, 4);
      const facts = reopened.host.history().filter(e => e.type === "talk.spoke");
      assert.deepEqual(read(reopened.host).read("同桌").map(r => r.sourceSequence), [facts[0].sequence, facts[0].sequence, facts[1].sequence, facts[1].sequence]);
      assert.deepEqual(catchUpEvidence(reopened.host), { processed: 0, remaining: 0 });
      assert.equal(reopened.host.history().filter(e => e.type === "evidence.delivered").length, 2);
    } finally { await reopened.host.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("malformed committed source fails closed, does not advance cursor or erase fact; normal commands cannot deliver", async () => {
  const malformed: PluginModule = { id: "malformed-dialogue", version: "1", inject: [DOMAIN_REGISTRY], provides: [], apply(ctx) {
    const domain = domainRegistry(ctx).register({ namespace: "talk", initial: null, commands: { "talk.say": () => [{ type: "talk.spoke", payload: { character: "同桌", player: "hi", reply: "hi", location: "教室" } }] }, reducers: { "talk.spoke": () => null } });
    ctx.effect(() => domain.dispose);
  } };
  const sources = [{ service: DIALOGUE_EVIDENCE_PROJECTOR, eventType: "talk.spoke" }];
  const host = await boot({ id: "malformed", plugins: [{ module: malformed, config: null }, { module: dialogueEvidence, config: null }, { module: evidenceStore(sources), config: { sources } }] });
  try {
    const source = host.execute(talk("malformed")).events[0];
    const command = { id: "fake", type: EVIDENCE_DELIVER, payload: { sequence: source.sequence, type: source.type, commandId: source.commandId, payload: source.payload } };
    assert.throws(() => host.execute(command), /command_unavailable/);
    const prepared = host.prepare(command); assert.equal(prepared.kind, "ready");
    assert.throws(() => host.executePrepared(prepared.ticket, { recipientId: "管理员" }), /evidence_candidate_forbidden/);
    host.cancelPrepared(prepared.ticket);
    assert.deepEqual(catchUpEvidence(host), { processed: 0, remaining: 1, failure: { sourceSequence: source.sequence, reason: "evidence_delivery_failed" } });
    assert.equal(read(host).cursor(), 0); assert.deepEqual(read(host).read("同桌"), []);
    assert.deepEqual(host.history(), [source]);
    host.execute(talk("later")); assert.equal(catchUpEvidence(host).remaining, 2); assert.equal(read(host).cursor(), 0);
  } finally { await host.close(); }
});

test("projector can fail and later resume in order; independent replacement and omission leave other plugins unchanged", async () => {
  let failing = true;
  const original = profile();
  const alternate: PluginModule = { id: "alternative-evidence-projector", version: "2", inject: [], provides: [DIALOGUE_EVIDENCE_PROJECTOR], apply(ctx) {
    const service: EvidenceProjectorV1 = { project(event) {
      if (failing && event.commandId === "two") throw Error("transient projector failure");
      const payload = object(event.payload);
      const audience = payload.audience;
      if (!Array.isArray(audience)) throw Error("audience_required");
      return audience.map(actor => ({ recipientId: string(actor), slot: "player-only", kind: "utterance", speaker: { kind: "player" }, text: string(payload.player), location: string(payload.location) }));
    } };
    ctx.provide(DIALOGUE_EVIDENCE_PROJECTOR, service);
  } };
  const host = await boot({ ...original, id: "alternate-projector", plugins: original.plugins.map(p => p.module.id === dialogueEvidence.id ? { module: alternate, config: null } : p) });
  try {
    const one = host.execute(talk("one")), two = host.execute(talk("two")); host.execute(talk("three"));
    assert.deepEqual(catchUpEvidence(host), { processed: 1, remaining: 2, failure: { sourceSequence: two.revision, reason: "evidence_delivery_failed" } });
    assert.equal(read(host).cursor(), one.revision); assert.equal(read(host).read("同桌").length, 1);
    failing = false;
    assert.deepEqual(catchUpEvidence(host), { processed: 2, remaining: 0 });
    assert.equal(read(host).read("同桌").length, 3); assert.ok(read(host).read("同桌").every(r => r.text === "你好" && r.slot === "player-only"));
  } finally { await host.close(); }
  const base = await openEvidenceWorld(agentCampus);
  try {
    assert.deepEqual(base.evidence, { processed: 0, remaining: 0 });
    const result = await runEvidenceTurn(base.host, turn(base.host), { id: "base", actors: ["同桌"], text: "你好" });
    assert.equal(result.turn.failure, undefined); assert.deepEqual(result.evidence, { processed: 0, remaining: 0 });
  } finally { await base.host.close(); }
});
