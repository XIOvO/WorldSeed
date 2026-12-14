// Offline diagnostic. The extra social field and deterministic reviewer are test fixtures only.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actor, scenario, type Game } from "../fixtures/recall-campus.ts";
import type { Json } from "../../src/sdk/index.ts";
import { COGNITION_CHECK_V4, type EventCognitionCheck, type EventCognitionReview } from "../../src/sdk/services/event-consumers.ts";
import { COGNITION_SOURCE } from "../../src/plugins/character-cif/index.ts";

const taste = "social-player-taste";
const initial = "我不喜欢甜食，但喜欢乌龙茶。";
const change = "我现在偶尔吃甜食了，不过饮料还是选无糖的。";
const first = "他说自己不喜欢甜食，喜欢乌龙茶。我还不知道他喝茶加不加糖。";
const second = "他现在偶尔吃甜食，饮料仍选无糖。之前提过喜欢乌龙茶。";
const retrieve = (g: Game) => g.host.service<EventCognitionCheck>(COGNITION_CHECK_V4)!;
const targets = (g: Game, who = actor) => retrieve(g).read(who);
const neutral = "看起来你还在考虑。";

async function probe(split: boolean) {
  const dir = mkdtempSync(join(tmpdir(), "cif-profile-"));
  let check: EventCognitionCheck | undefined;
  let clippedAccepted: boolean | undefined;
  const reviewer: EventCognitionReview = {
    async assess(b) {
      const fact = b.evidence.find(e => e.literalPlayerStatements.includes(b.day === 1 ? initial : change));
      if (!fact || b.actorId !== actor) return { l2: { impacts: [], knowledge: [] }, identityImpacts: [] };
      const evidenceId = fact.id;
      if (b.day === 1) {
        // Dry run only. Never commit the misleading substring from “不喜欢甜食”.
        assert.ok(check);
        try {
          check.preview({ actorId: actor, day: b.day, evidenceIds: b.evidence.map(e => e.id) },
            { l2: { impacts: [], knowledge: [{ evidenceId, quote: "喜欢甜食" }] }, identityImpacts: [] });
          clippedAccepted = true;
        } catch (e) {
          assert.match(String(e), /cognition_evidence_invalid/);
          clippedAccepted = false;
        }
      }
      const knowledge = (b.day === 1 ? ["我不喜欢甜食", "喜欢乌龙茶"] : [change]).map(quote => ({ evidenceId, quote }));
      const impacts = split ? [{ targetId: taste, groupId: "reported", evidenceId, direction: "oppose",
        diagnosticity: 0.8, credibility: 0.9, novelty: 1, reason: "本人陈述补充或修正旧印象，不能推断关系。" }] : [];
      return { l2: { knowledge, impacts }, identityImpacts: [] };
    },
    async revise(items, brief) {
      return items.map(({ target }) => {
        assert.equal(target.id, taste);
        return { targetId: taste, text: brief.day === 1 ? first : second };
      });
    },
    async proposeIdentityBatch() { throw Error("unexpected_identity_review"); },
  };
  const { profile, open, start, play, promptRows } = scenario(dir, () => Array(384).fill(1), reviewer);
  if (split) {
    const entry = profile.plugins.find(p => p.module.id === "character-cif")!;
    const cfg = structuredClone(entry.config) as { actors: { actorId: string; sources: { id: string }[]; entries: Json[] }[]; policies: Json[] };
    for (const a of cfg.actors) {
      a.entries.push({ id: taste, kind: "social", targetId: "player", text: "我还不了解玩家的饮食偏好。",
        version: 1, sourceIds: [a.sources[0].id] });
      cfg.policies.push({ actorId: a.actorId, targetId: taste, threshold: 20,
        groups: [{ id: "reported", description: "有关本人饮食偏好的直接陈述", capacity: 60 }] });
    }
    entry.config = cfg;
  }
  let m = open();
  const fields = async (text: string, who = actor) => {
    const rows = await m.use(g => promptRows(g, text, who));
    return rows.filter(row => row.source === COGNITION_SOURCE).map(row => {
      assert.equal(row.audience.actorId, who);
      return { id: String(row.id), text: String(row.text) };
    });
  };
  const ask = "去自动贩卖机帮我选一瓶饮料吧。";
  const current = async () => (await m.use(g => targets(g))).find(t => t.id === taste);
  try {
    await m.newGame("社交认知实验");
    await m.use(start);

    const before = await m.use(g => targets(g).find(t => t.id === "social-player"));
    assert.ok(before);
    const advance = async (g: Game, text: string) => {
      check = retrieve(g);
      try { await play(g, [neutral], text); }
      finally { check = undefined; }
    };
    await m.use(g => advance(g, initial));
    assert.equal(await m.use(g => retrieve(g).nextDay(actor)), 2);
    assert.notEqual(clippedAccepted, undefined);
    const saved = await m.save("更正前");
    const direct = await fields("甜食和乌龙茶，你还记得吗？");
    const indirect = await fields(ask);
    for (const who of [actor, "管理员"]) {
      const request = await m.use(g => promptRows(g, ask, who));
      const mentions = request.filter(row => /甜食|乌龙茶/.test(JSON.stringify(row))).map(r => r.source ?? "observation");
      console.log(JSON.stringify({ split, who, vendingMentions: mentions }));
      if (who === "管理员") assert.deepEqual(mentions, []);
    }
    const outsider = await fields("甜食和乌龙茶，你还记得吗？", "管理员");
    assert.ok(!outsider.some(r => r.text.includes("喜欢甜食") || r.text.includes("喜欢乌龙茶")));
    if (split) {
      assert.equal((await current())?.text, first);
      assert.ok(indirect.some(r => r.id === taste && r.text.includes(first)));
      assert.equal((await m.use(g => targets(g, "管理员"))).find(t => t.id === taste)?.version, 1);
    }
    await m.use(g => advance(g, change));
    assert.equal(await m.use(g => retrieve(g).nextDay(actor)), 3);
    await m.close();
    m = open();
    await m.resume();
    const later = await fields("甜食和乌龙茶，你还记得吗？");
    assert.deepEqual(await m.use(g => targets(g).find(t => t.id === "social-player")), before);
    const claims = (rows: typeof direct) => rows.filter(r => r.id.startsWith("reported-")).map(r => r.text.split("玩家曾说：").at(-1));
    console.log(JSON.stringify({ split, clippedAccepted, direct: claims(direct), vending: claims(indirect),
      vendingTaste: indirect.find(r => r.id === taste)?.text, afterCorrection: claims(later),
      updatedTaste: (await current())?.text, unchangedRelationship: true }));
    if (split) {
      assert.equal((await current())?.version, 3);
      assert.equal((await current())?.text, second);
      await m.load(saved.number);
      assert.equal((await current())?.text, first);
      assert.ok(!(await fields(ask)).some(r => r.text.includes("现在偶尔")));
    }
  } finally {
    await m.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
await probe(false);
await probe(true);
