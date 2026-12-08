import { object, type PluginModule } from "../../sdk/index.ts";
import { SPEECH_DURATION_V1, type SpeechDurationV1 } from "../../sdk/services/world-clock.ts";

export const speechDuration: PluginModule = { id: "speech-duration", version: "1.0.0", inject: [], provides: [SPEECH_DURATION_V1], apply(ctx, config) {
  const rate = object(config).charactersPerMinute;
  if (typeof rate !== "number" || !Number.isInteger(rate) || rate < 30 || rate > 1000) throw Error("speech_rate_invalid");
  const service: SpeechDurationV1 = { seconds(utterances) {
    if (!Array.isArray(utterances) || utterances.length > 32 || utterances.some(x => typeof x !== "string" || x.length > 4000)) throw Error("speech_invalid");
    const count = (utterances as readonly string[]).reduce((n, s) => n + Array.from(s.normalize("NFKC")).filter(c => /[\p{L}\p{N}]/u.test(c)).length, 0);
    return Math.ceil(count * 60 / rate);
  } };
  ctx.provide(SPEECH_DURATION_V1, service);
} };
