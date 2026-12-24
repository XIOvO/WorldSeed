import { object, type PluginModule } from "../../sdk/index.ts";
import {
  BOND_CONTEXT_SOURCE,
  BOND_V1,
  type ActorBond,
  type BondStage,
  type BondV1,
} from "../../sdk/services/bond.ts";
import type { ContextFragment, ContextQuery, ContextSourceV1 } from "../../sdk/services/context.ts";
import { EVIDENCE_V2, type EventEvidenceRecord, type EventEvidenceV2 } from "../../sdk/services/evidence-events.ts";
import { OPENING_V1, type OpeningV1 } from "../../sdk/services/opening.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";

export interface BondActorConfig {
  name: string;
  initialScore?: number;
  memberScore?: number;
  knownKey?: string;
  addressLadder?: readonly [string, string, string, string, string, string];
  boundaries?: Partial<Record<BondStage, string>>;
}

const STAGE_ORDER: readonly BondStage[] = ["stranger", "acquaintance", "friendly", "close", "crush", "lover"];
const STAGE_LABELS: Record<BondStage, string> = {
  stranger: "初识",
  acquaintance: "熟络",
  friendly: "友好",
  close: "信赖",
  crush: "暧昧",
  lover: "恋人",
};

const DEFAULT_BOUNDARIES: Record<BondStage, string> = {
  stranger: "保持礼貌距离，不轻易吐露私事。",
  acquaintance: "可以自然闲聊，但仍留有分寸与试探。",
  friendly: "愿意主动分享日常与看法，接受结伴或私聊。",
  close: "彼此信任，愿意倾诉烦恼并接受单独约会。",
  crush: "会留意对方的一举一动，言语间带有微妙的心动与试探。",
  lover: "已确认彼此心意，坦诚亲近、会在意与对方的专属时光。",
};

export function stageForScore(score: number): BondStage {
  if (score >= 95) return "lover";
  if (score >= 80) return "crush";
  if (score >= 60) return "close";
  if (score >= 35) return "friendly";
  if (score >= 15) return "acquaintance";
  return "stranger";
}

function clampScore(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

function scoreRecord(rec: EventEvidenceRecord): { delta: number; note: string } {
  const place = rec.location ? `在${rec.location}` : "";
  if (rec.sourceType === "talk.spoke") {
    const p = rec.payload as { player?: unknown };
    const text = typeof p?.player === "string" ? p.player : "";
    const warm = /谢谢|感谢|辛苦|喜欢|开心|不错|厉害|温柔|可爱|帮忙|陪你|一起/u.test(text);
    const harsh = /讨厌|滚|闭嘴|无聊|烦|笨|蠢/u.test(text);
    const delta = harsh ? -2 : warm ? 3 : 2;
    return { delta, note: `${place}有过交谈`.trim() };
  }
  if (rec.sourceType === "phone.posted") {
    return { delta: 2, note: "在 LINE 上有过私聊" };
  }
  if (rec.sourceType === "navigation.invite") {
    return { delta: 4, note: `${place}一起同行`.trim() };
  }
  if (rec.sourceType === "items.act") {
    const p = rec.payload as { action?: unknown };
    if (p?.action === "gift" || p?.action === "give") {
      return { delta: 5, note: `${place}收到了心意礼物`.trim() };
    }
    return { delta: 1, note: `${place}有过物品互动`.trim() };
  }
  if (rec.sourceType === "wsp.chosen") {
    return { delta: 3, note: `${place}共同经历了委托事件`.trim() };
  }
  return { delta: 0, note: "" };
}

function defaultAddress(stage: BondStage, family: string, given: string, ladder?: readonly string[]): string {
  if (ladder && ladder.length === 6) {
    return ladder[STAGE_ORDER.indexOf(stage)];
  }
  const full = `${family}${given}`.trim();
  if (!full) return "你";
  if (stage === "stranger" || stage === "acquaintance") return family ? `${family}同学` : full;
  if (stage === "friendly" || stage === "close") return full;
  return given || full;
}

export const characterBond: PluginModule = {
  id: "character-bond",
  version: "1.0.0",
  inject: [EVIDENCE_V2, WORLD_CLOCK_V1, OPENING_V1],
  provides: [BOND_V1, BOND_CONTEXT_SOURCE],
  apply(ctx, config) {
    const raw = object(config);
    const specs = (Array.isArray(raw.actors) ? raw.actors : []) as unknown as BondActorConfig[];
    if (!specs.length || specs.some(a => !a || typeof a.name !== "string" || !a.name.trim())) {
      throw Error("character_bond_config_invalid");
    }
    const evidence = ctx.get(EVIDENCE_V2) as EventEvidenceV2;
    const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
    const opening = ctx.get(OPENING_V1) as OpeningV1;

    let cachedCursor = -1;
    let cachedOpeningKey = "";
    let cachedList: ActorBond[] = [];

    function computeAll(): ActorBond[] {
      const cur = opening.current();
      const cursor = evidence.cursor();
      const openingKey = cur ? `${cur.date}:${cur.answers?.relation ?? ""}:${cur.answers?.["family-name"] ?? ""}:${cur.answers?.["given-name"] ?? ""}` : "";
      if (cursor === cachedCursor && openingKey === cachedOpeningKey && cachedList.length) {
        return cachedList;
      }

      const relation = cur?.answers?.relation;
      const family = String(cur?.answers?.["family-name"] ?? "").trim();
      const given = String(cur?.answers?.["given-name"] ?? "").trim();
      const today = clock.view().date;

      const list: ActorBond[] = specs.map(spec => {
        let score = clampScore(spec.initialScore ?? 10);
        let impression = "尚未深入交流";
        if (relation === "member" && spec.memberScore !== undefined) {
          score = Math.max(score, clampScore(spec.memberScore));
          impression = "同为社团成员，彼此已经认识";
        } else if (spec.knownKey && cur?.answers?.[spec.knownKey]?.trim()) {
          score = Math.max(score, 18);
          impression = "开局前已有过交集";
        }

        let interactions = 0;
        let lastDate: string | null = null;
        let dayDate: string | null = null;
        let dayGain = 0;

        const recs = evidence.read(spec.name).slice().sort((x, y) => x.sourceSequence - y.sourceSequence);
        for (const r of recs) {
          const date = r.time?.date ?? today;
          if (dayDate !== date) {
            dayDate = date;
            dayGain = 0;
          }
          const { delta, note } = scoreRecord(r);
          if (delta !== 0) {
            const allowedDelta = delta > 0 ? Math.max(0, Math.min(delta, 14 - dayGain)) : delta;
            score = clampScore(score + allowedDelta);
            if (allowedDelta > 0) dayGain += allowedDelta;
            interactions += 1;
            lastDate = date;
            if (note) impression = `${date} ${note}`;
          }
        }

        const stage = stageForScore(score);
        return {
          actor: spec.name,
          score,
          stage,
          stageLabel: STAGE_LABELS[stage],
          addressAs: defaultAddress(stage, family, given, spec.addressLadder),
          impression,
          boundary: spec.boundaries?.[stage] ?? DEFAULT_BOUNDARIES[stage],
          interactions,
          lastDate,
        };
      });

      cachedCursor = cursor;
      cachedOpeningKey = openingKey;
      cachedList = list;
      return list;
    }

    const service: BondV1 = {
      list: () => computeAll(),
      get: (actor: string) => computeAll().find(a => a.actor === actor) ?? null,
      forPrompt: (actor: string) => {
        const v = service.get(actor);
        if (!v) return "";
        return [
          `[关系阶段] ${v.stageLabel}（好感 ${v.score}/100，累计互动 ${v.interactions} 次）`,
          `[对玩家称呼] ${v.addressAs}`,
          `[近期印象] ${v.impression}`,
          `[相处边界] ${v.boundary}`,
        ].join("\n");
      },
    };
    ctx.provide(BOND_V1, service);

    ctx.provide(BOND_CONTEXT_SOURCE, {
      read(query: Readonly<ContextQuery>): readonly ContextFragment[] {
        if (query.scope !== "actor") return [];
        const text = service.forPrompt(query.actorId);
        if (!text) return [];
        return [{
          id: `bond:${query.actorId}`,
          revision: String(evidence.cursor()),
          audience: { kind: "actor", actorId: query.actorId },
          stability: "dynamic",
          priority: 18,
          required: false,
          text,
        }];
      },
    } satisfies ContextSourceV1);
  },
};
