import type { AssetPack } from "./asset-pack.ts";
import type { ActorCue } from "./web-projection.ts";
import { journalExpression } from "./debug-journal.ts";

export function expressionStage(assets: AssetPack, cues: ReadonlyMap<string, ActorCue>) {
  function labels(actor: string) {
    const sprite = assets.resolveActorSprite(actor, cues.get(actor));
    if (!sprite) return [];
    const character = assets.manifest?.characters[sprite.charId];
    if (!character) return [];
    const ids = character.outfits[sprite.outfit]?.poses[sprite.pose] ?? [];
    return Array.from(
      new Set(
        ids
          .map((id) => character.expressions[id]?.emotion?.toLowerCase() ?? "")
          .filter((tag) => /^[a-z][a-z0-9_-]{0,47}$/.test(tag)),
      ),
    );
  }
  function committed(
    actor: string,
    requested: string | undefined,
    selected: string | undefined,
    explicit: boolean,
  ) {
    const cue = cues.get(actor);
    const sprite = assets.resolveActorSprite(
      actor,
      selected ? { outfit: cue?.outfit, pose: cue?.pose, emotion: selected } : cue,
    );
    journalExpression({
      actor,
      requested,
      source: explicit ? "model" : selected ? "inferred" : "unchanged",
      matched: selected ? sprite?.emotion : undefined,
      reason: !sprite
        ? "no_sprite"
        : explicit
          ? "exact"
          : requested === undefined
            ? "missing"
            : requested
              ? "unsupported"
              : "invalid",
    });
  }
  return { labels, committed };
}
