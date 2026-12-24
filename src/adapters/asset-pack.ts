import { existsSync, readFileSync } from "node:fs";
import { join, normalize, resolve, sep } from "node:path";

export interface ExpressionMeta {
  emotion: string;
  label_zh: string;
  visual_cue?: string;
}

export interface OutfitMeta {
  label_zh: string;
  label_en?: string;
  source?: string;
  poses: Record<string, string[]>;
}

export interface CharacterManifest {
  id: string;
  name_zh: string;
  name_en?: string;
  name_ja?: string;
  role?: string;
  poseLabels?: Record<string, string>;
  outfits: Record<string, OutfitMeta>;
  expressions: Record<string, ExpressionMeta>;
}

export interface BackgroundManifest {
  id: string;
  name_zh: string;
  name_en?: string;
  category?: string;
  variants: Record<string, string>;
}

export interface BgmManifest {
  id: string;
  path: string;
  title?: string;
}

export interface AssetManifest {
  schemaVersion: string;
  characters: Record<string, CharacterManifest>;
  backgrounds: Record<string, BackgroundManifest>;
  bgm?: Record<string, BgmManifest> | BgmManifest[];
}

export interface LipSyncEntry {
  width: number;
  height: number;
  baseUrl: string;
  mouth: {
    x: number;
    y: number;
    frames: string[];
    intervalMs: number;
  };
}

export interface ResolvedActorSprite {
  charId: string;
  outfit: string;
  pose: string;
  exprId: string;
  emotion: string;
  labelZh: string;
  baseUrl: string;
  width?: number;
  height?: number;
  mouth?: LipSyncEntry["mouth"];
}

export interface AssetPack {
  readonly assetsDir: string | null;
  readonly game2Dir: string | null;
  readonly manifest: AssetManifest | null;
  readonly lipSyncCount: number;
  resolveCharacterId(nameOrId: string): string | null;
  resolveBackgroundUrl(location: string, timeOfDay: "day" | "sunset" | "night"): string | null;
  resolveActorSprite(
    nameOrId: string,
    cue?: { outfit?: string; pose?: string; emotion?: string; exprId?: string },
  ): ResolvedActorSprite | null;
  publicIndex(): {
    available: boolean;
    hasLipSync: boolean;
    characters: Record<
      string,
      {
        id: string;
        name_zh: string;
        poseLabels: Record<string, string>;
        outfits: Record<string, { label_zh: string; poses: Record<string, string[]> }>;
        expressions: Record<string, ExpressionMeta>;
        lipSyncKeys: string[];
      }
    >;
    bgm: { id: string; url: string }[];
  };
}

const EMOTION_SYNONYMS: Record<string, readonly string[]> = {
  gentle: ["smile", "happy", "neutral"],
  happy: ["smile", "joy", "gentle"],
  joy: ["happy", "smile"],
  smile: ["happy", "gentle", "neutral"],
  neutral: ["smile", "gentle", "serious"],
  shy_smile: ["shy", "shy_happy", "smile"],
  shy_happy: ["shy", "shy_smile", "happy"],
  tsundere: ["shy", "pout", "annoyed"],
  shy: ["shy_smile", "tsundere", "awkward_smile", "awkward"],
  awkward_smile: ["awkward", "apologetic", "shy", "smile"],
  awkward: ["awkward_smile", "worried", "uneasy"],
  apologetic: ["awkward_smile", "sad", "worried"],
  pout: ["annoyed", "tsundere", "angry"],
  angry: ["annoyed", "stern", "serious"],
  annoyed: ["exasperated", "pout", "angry", "stern"],
  disgusted_side_eye: ["exasperated", "annoyed", "cold", "stern"],
  exasperated: ["sigh", "annoyed", "disgusted_side_eye", "awkward"],
  sigh: ["exasperated", "serious", "sad", "neutral"],
  cold: ["stern", "serious", "neutral"],
  stern: ["serious", "cold", "annoyed"],
  serious: ["stern", "cold", "neutral"],
  uneasy: ["worried", "awkward", "sad"],
  worried: ["uneasy", "sad", "awkward"],
  sad: ["worried", "sigh", "apologetic"],
  surprised: ["worried", "awkward"],
  teasing: ["smug", "smile", "happy"],
  smug: ["teasing", "smile", "neutral"],
  smug_deadpan: ["exasperated", "smug", "disgusted_side_eye"],
};

/** Strictly resolves a relative request path inside rootDir, rejecting traversal. */
export function safeResolve(rootDir: string, reqSubpath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(reqSubpath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const cleaned = normalize(decoded).replace(/^([/\\])+/, "");
  const root = resolve(rootDir);
  const full = resolve(root, cleaned);
  if (full !== root && !full.startsWith(root + sep)) return null;
  return full;
}

/**
 * Parses Ren'Py `chara_info.rpy` Composite entries (MTRCS_II / game2) to extract
 * pixel-accurate base sprite + mouth-open animation patch coordinates.
 */
function parseGame2LipSync(game2Dir: string): Map<string, LipSyncEntry> {
  const result = new Map<string, LipSyncEntry>();
  const rpyPath = join(game2Dir, "MTRCS_II_scripts", "chara_rpy", "chara_info.rpy");
  if (!existsSync(rpyPath)) return result;

  const text = readFileSync(rpyPath, "utf8");

  // 1. Collect animation blocks: `image yuk_mac_01L:` / `image yuk_lac_01L:` -> frames + pause
  const animFrames = new Map<string, { frames: string[]; intervalMs: number }>();
  const animRegex = /^image\s+([a-z0-9_]+_[ml][a-z0-9]{2}_[0-9]{2}L)\s*:\s*\r?\n((?:[ \t]+.*\r?\n?)+)/gim;
  for (const match of text.matchAll(animRegex)) {
    const animName = match[1].toLowerCase();
    const body = match[2];
    const frames = [...body.matchAll(/"(images\/chara\/[^"]+\.png)"/gi)].map(
      m => "/game2-assets/" + m[1],
    );
    const pauseMatch = body.match(/pause\s+([0-9.]+)/i);
    const intervalMs = pauseMatch ? Math.max(60, Math.round(Number(pauseMatch[1]) * 1000)) : 150;
    if (frames.length > 0) animFrames.set(animName, { frames, intervalMs });
  }

  // 2. Collect Composite blocks (prefer standard Medium `m` framing, fallback to Large `l`)
  const compRegex =
    /^image\s+([a-z0-9]+)\s+([ml])([a-z0-9])([a-z0-9])_([0-9]{2})\s*=\s*Composite\(\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*,\s*\(\s*0\s*,\s*0\s*\)\s*,\s*"(images\/chara\/[^"]+\.png)"\s*,\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*,\s*"([^"]+)"\s*\)/gim;
  for (const match of text.matchAll(compRegex)) {
    const charId = match[1].toUpperCase();
    const size = match[2].toLowerCase();
    const outfit = match[3].toUpperCase();
    const pose = match[4].toUpperCase();
    const expr = match[5];
    const width = Number(match[6]);
    const height = Number(match[7]);
    const baseRel = match[8];
    const mx = Number(match[9]);
    const my = Number(match[10]);
    const animName = match[11].toLowerCase();
    const key = `${charId}/${outfit}/${pose}/${expr}`;
    // Keep Medium framing once found; allow Medium to overwrite Large fallback.
    if (size === "l" && result.has(key)) continue;
    const anim = animFrames.get(animName);
    if (!anim) continue;
    if (!existsSync(join(game2Dir, baseRel))) continue;
    result.set(key, {
      width,
      height,
      baseUrl: "/game2-assets/" + baseRel,
      mouth: { x: mx, y: my, frames: anim.frames, intervalMs: anim.intervalMs },
    });
  }
  return result;
}

export function loadAssetPack(assetsDir: string | null, game2Dir: string | null = null, locationAliases: Readonly<Record<string, string>> = {}): AssetPack {
  let manifest: AssetManifest | null = null;
  if (assetsDir) {
    const manifestPath = join(assetsDir, "manifest.json");
    if (existsSync(manifestPath)) {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as AssetManifest;
    }
  }
  const lipSync = game2Dir ? parseGame2LipSync(game2Dir) : new Map<string, LipSyncEntry>();

  const charAlias = new Map<string, string>();
  const bgAlias = new Map<string, string>();
  if (manifest) {
    for (const [cid, ch] of Object.entries(manifest.characters)) {
      charAlias.set(cid.toLowerCase(), cid);
      if (ch.name_zh) charAlias.set(ch.name_zh.toLowerCase(), cid);
      if (ch.name_en) charAlias.set(ch.name_en.toLowerCase(), cid);
      if (ch.name_ja) charAlias.set(ch.name_ja.toLowerCase(), cid);
    }
    for (const [bid, bg] of Object.entries(manifest.backgrounds)) {
      bgAlias.set(bid.toLowerCase(), bid);
      if (bg.name_zh) bgAlias.set(bg.name_zh.toLowerCase(), bid);
      if (bg.name_en) bgAlias.set(bg.name_en.toLowerCase(), bid);
    }
  }
  for (const [alias, bid] of Object.entries(locationAliases)) {
    if (!bgAlias.has(alias.toLowerCase())) bgAlias.set(alias.toLowerCase(), bid);
  }

  function resolveCharacterId(nameOrId: string): string | null {
    return charAlias.get(nameOrId.trim().toLowerCase()) ?? null;
  }

  function resolveBackgroundUrl(location: string, timeOfDay: "day" | "sunset" | "night"): string | null {
    if (!manifest || !assetsDir) return null;
    const bid = bgAlias.get(location.trim().toLowerCase());
    if (!bid) return null;
    const bg = manifest.backgrounds[bid];
    if (!bg) return null;
    const rel = bg.variants[timeOfDay] ?? bg.variants.day ?? Object.values(bg.variants)[0];
    return rel ? "/pack/" + rel : null;
  }

  function resolveActorSprite(
    nameOrId: string,
    cue?: { outfit?: string; pose?: string; emotion?: string; exprId?: string },
  ): ResolvedActorSprite | null {
    if (!manifest || !assetsDir) return null;
    const charId = resolveCharacterId(nameOrId);
    if (!charId) return null;
    const ch = manifest.characters[charId];
    if (!ch) return null;

    const outfitKeys = Object.keys(ch.outfits).sort();
    if (outfitKeys.length === 0) return null;
    const outfit = cue?.outfit && ch.outfits[cue.outfit] ? cue.outfit : outfitKeys.includes("A") ? "A" : outfitKeys[0];
    const outfitMeta = ch.outfits[outfit];

    const poseKeys = Object.keys(outfitMeta.poses).sort();
    if (poseKeys.length === 0) return null;
    const pose = cue?.pose && outfitMeta.poses[cue.pose] ? cue.pose : poseKeys.includes("C") ? "C" : poseKeys[0];
    const availableExprs = outfitMeta.poses[pose];
    if (!availableExprs || availableExprs.length === 0) return null;

    let exprId: string | undefined;
    if (cue?.exprId && availableExprs.includes(cue.exprId)) {
      exprId = cue.exprId;
    } else if (cue?.emotion) {
      const target = cue.emotion.trim().toLowerCase();
      // 1. Exact emotion match
      exprId = availableExprs.find(id => ch.expressions[id]?.emotion.toLowerCase() === target);
      // 2. Partial match on emotion or label_zh
      if (!exprId) {
        exprId = availableExprs.find(id => {
          const ex = ch.expressions[id];
          return ex && (ex.emotion.toLowerCase().includes(target) || ex.label_zh.toLowerCase().includes(target));
        });
      }
      // 3. Synonym fallback chain
      if (!exprId) {
        for (const syn of EMOTION_SYNONYMS[target] ?? []) {
          exprId = availableExprs.find(id => ch.expressions[id]?.emotion.toLowerCase() === syn);
          if (exprId) break;
        }
      }
    }
    if (!exprId) {
      exprId = availableExprs.includes("01") ? "01" : availableExprs[0];
    }

    const exprMeta = ch.expressions[exprId] ?? { emotion: "neutral", label_zh: exprId };
    const lipKey = `${charId}/${outfit}/${pose}/${exprId}`;
    const lip = lipSync.get(lipKey);

    if (lip) {
      return {
        charId,
        outfit,
        pose,
        exprId,
        emotion: exprMeta.emotion,
        labelZh: exprMeta.label_zh,
        baseUrl: lip.baseUrl,
        width: lip.width,
        height: lip.height,
        mouth: lip.mouth,
      };
    }

    return {
      charId,
      outfit,
      pose,
      exprId,
      emotion: exprMeta.emotion,
      labelZh: exprMeta.label_zh,
      baseUrl: `/pack/chara/${charId}/${outfit}/${pose}/${exprId}.png`,
    };
  }

  function publicIndex() {
    if (!manifest || !assetsDir) {
      return { available: false, hasLipSync: false, characters: {}, bgm: [] };
    }
    const characters: ReturnType<AssetPack["publicIndex"]>["characters"] = {};
    for (const [cid, ch] of Object.entries(manifest.characters)) {
      const outfits: Record<string, { label_zh: string; poses: Record<string, string[]> }> = {};
      for (const [oid, o] of Object.entries(ch.outfits)) {
        const poses: Record<string, string[]> = {};
        for (const [pid, exprs] of Object.entries(o.poses)) {
          poses[pid] = [...exprs].sort();
        }
        outfits[oid] = { label_zh: o.label_zh, poses };
      }
      const lipSyncKeys = [...lipSync.keys()].filter(k => k.startsWith(cid + "/"));
      characters[cid] = {
        id: cid,
        name_zh: ch.name_zh,
        poseLabels: ch.poseLabels ?? {},
        outfits,
        expressions: ch.expressions,
        lipSyncKeys,
      };
    }
    const rawBgm = manifest.bgm ? (Array.isArray(manifest.bgm) ? manifest.bgm : Object.values(manifest.bgm)) : [];
    const bgm = rawBgm
      .filter((item): item is BgmManifest => Boolean(item && item.id && item.path))
      .map(item => ({ id: item.id, url: "/pack/" + item.path }));
    return { available: true, hasLipSync: lipSync.size > 0, characters, bgm };
  }

  return {
    assetsDir,
    game2Dir,
    manifest,
    lipSyncCount: lipSync.size,
    resolveCharacterId,
    resolveBackgroundUrl,
    resolveActorSprite,
    publicIndex,
  };
}
