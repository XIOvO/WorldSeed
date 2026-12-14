import type { WorldProfile } from "../sdk/index.ts";
import { placeNavigation, reviewedNavigation } from "../plugins/navigation/timed.ts";
import { piPassageReviewer } from "../plugins/decision-pi/passage.ts";
import type { PiBinding } from "../plugins/decision-pi/json-call.ts";

/** Keep existing save compositions intact. The reviewer receives no game handle. */
export function withPassageReview(base: WorldProfile, reviewer: WorldProfile["plugins"][number]): WorldProfile {
  if (!base.plugins.some(p => p.module === placeNavigation)) throw Error("passage_profile_invalid");
  return { id: base.id + "-review", plugins: base.plugins.flatMap<WorldProfile["plugins"][number]>(p =>
    p.module === placeNavigation ? [reviewer, { ...p, module: reviewedNavigation }] : [p]) };
}

export function withPiPassageReview(base: WorldProfile, binding: PiBinding, model: string): WorldProfile {
  return withPassageReview(base, { module: piPassageReviewer(binding),
    config: { provider: binding.provider.id, mode: binding.mode, model, maxTokens: 1024 } });
}
