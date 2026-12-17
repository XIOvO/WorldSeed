import { object, type WorldProfile } from "../sdk/index.ts";
import { PERCEPTION_V1 } from "../sdk/services/perception.ts";
import { CONTEXT_V1, type ContextSourceBinding } from "../sdk/services/context.ts";
import { activationEventCif, perceivedEventCif } from "../plugins/character-cif/evolution.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import { dailyMemoryStore } from "../plugins/daily-memory/index.ts";
import { groupTimedAgentDialogue, perceivedGroupDialogue } from "../plugins/dialogue-agent/index.ts";
import { perceivedSpeech, SPEECH_ACTIONS } from "../plugins/player-action-standard/index.ts";

/** Compose last, after selecting the pinned opening, dialogue mode and optional character state. */
export function withCharacterPerception<T extends WorldProfile>(base: T): Omit<T, keyof WorldProfile> & WorldProfile {
  const cif = base.plugins.find(p => p.module === activationEventCif);
  const dialogue = base.plugins.find(p => p.module === groupTimedAgentDialogue);
  const memory = base.plugins.find(p => p.module.id === "daily-memory");
  const builder = base.plugins.find(p => p.module.provides.includes(CONTEXT_V1));
  const speech = base.plugins.find(p => p.module.provides.includes(SPEECH_ACTIONS));
  if (!cif || !dialogue || !memory || !["3.0.0", "3.1.0"].includes(memory.module.version) ||
      !builder || builder.module.id !== "context-builder" || !speech ||
      base.plugins.some(p => p.module.provides.includes(PERCEPTION_V1))) throw Error("perception_profile_invalid");
  const sources = object(builder.config).sources as unknown as ContextSourceBinding[];
  // A catalog can pin a different start than the campus template. Replay must use the same
  // epoch as the selected world clock. Apply at this new composition boundary to retain old save pins.
  const clock = base.plugins.find(p => p.module.id === "day-clock");
  if (!clock) throw Error("perception_clock_required");
  const { date, secondOfDay } = object(clock.config);
  const plugins = base.plugins.filter(p => p !== dialogue).map(p => {
    if (p.module.id === "event-time") return { ...p, config: { ...object(p.config), date, secondOfDay } };
    if (p === builder) return { ...p, module: contextBuilder(sources, true) };
    if (p === cif) return { ...p, module: perceivedEventCif };
    if (p === speech) return { ...p, module: perceivedSpeech(p.module) };
    if (p === memory) return { ...p, module: dailyMemoryStore(String(object(memory.config).cognitionSource),
      true, true, memory.module.version === "3.1.0", true) };
    return p;
  });
  // The dialogue owner now consumes the observer view supplied by CIF.
  plugins.splice(plugins.findIndex(p => p.module === perceivedEventCif) + 1, 0,
    { ...dialogue, module: perceivedGroupDialogue });
  return { ...base, id: base.id + "-perception", plugins };
}
