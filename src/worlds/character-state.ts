import { object, type WorldProfile } from "../sdk/index.ts";
import { CONTEXT_V1, type ContextSourceBinding } from "../sdk/services/context.ts";
import { CHARACTER_REPLY_V1, CHARACTER_STATE_SOURCE } from "../sdk/services/character-state.ts";
import { characterState } from "../plugins/character-state/index.ts";
import { contextBuilder } from "../plugins/context-builder/index.ts";
import { speechPlayerActions, continuousSpeechPlayerActions, statefulSpeechPlayerActions,
  statefulGroupSpeechPlayerActions, SPEECH_ACTIONS } from "../plugins/player-action-standard/index.ts";

/** Apply after selecting the dialogue mode and a provider supporting joint replies. */
export function withCharacterState<T extends WorldProfile>(base: T): Omit<T, keyof WorldProfile> & WorldProfile {
  const builder = base.plugins.find(p => p.module.provides.includes(CONTEXT_V1));
  const speech = base.plugins.find(p => p.module.provides.includes(SPEECH_ACTIONS));
  const mode = speech?.module === speechPlayerActions ? statefulSpeechPlayerActions :
    speech?.module === continuousSpeechPlayerActions ? statefulGroupSpeechPlayerActions : undefined;
  if (!builder || builder.module.id !== "context-builder" || !mode ||
      !base.plugins.some(p => p.module.provides.includes(CHARACTER_REPLY_V1)) ||
      base.plugins.some(p => p.module.provides.includes(CHARACTER_STATE_SOURCE))) throw Error("character_state_profile_invalid");
  const settings = object(builder.config);
  if (!Array.isArray(settings.sources)) throw Error("character_state_profile_invalid");
  const sources = settings.sources.map((value): ContextSourceBinding => {
    const { service, scope } = object(value);
    if (typeof service !== "string" || (scope !== "actor" && scope !== "public")) throw Error("character_state_profile_invalid");
    return { service, scope };
  });
  sources.push({ service: CHARACTER_STATE_SOURCE, scope: "actor" });
  const plugins = base.plugins.flatMap((p): WorldProfile["plugins"][number][] => {
    if (p === builder) return [
      { module: characterState, config: null },
      { module: contextBuilder(sources), config: { ...settings, sources: sources.map(s => ({ ...s })) } },
    ];
    return [p === speech ? { ...p, module: mode } : p];
  });
  return { ...base, id: base.id + "-character-state", plugins };
}
