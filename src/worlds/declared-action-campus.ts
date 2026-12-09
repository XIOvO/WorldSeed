import type {WorldProfile} from "../sdk/index.ts";
import {PLAYER_ACTION_INTERPRETER_V1} from "../sdk/services/player-action.ts";
import {declaredActionInterpreter} from "../plugins/player-action-interpreter/declared.ts";
import {navigationPlayerActions,timePlayerActions,speechPlayerActions,continuousSpeechPlayerActions,NAV_ACTIONS,TIME_ACTIONS,SPEECH_ACTIONS} from "../plugins/player-action-standard/index.ts";

/** Explicit composition root: extra domain services are selected by profile, not a global registry. */
export function declaredActionWorld(base:WorldProfile,additionalServices:readonly string[]=[],standard=true):WorldProfile{
  const builtins=standard?[NAV_ACTIONS,TIME_ACTIONS,SPEECH_ACTIONS]:[],services=[...builtins,...additionalServices];
  const plugins=[...base.plugins.filter(p=>!p.module.provides.includes(PLAYER_ACTION_INTERPRETER_V1)),...(standard?[{module:navigationPlayerActions,config:null},{module:timePlayerActions,config:null},{module:speechPlayerActions,config:null}]:[]),{module:declaredActionInterpreter(services),config:{services}}];
  return {id:`${base.id}-declared-actions`,plugins};
}

/** Select the continuous group exchange without changing existing profile pins. */
export function withContinuousGroupDialogue<T extends WorldProfile>(base: T): Omit<T, keyof WorldProfile> & WorldProfile {
  const speech = base.plugins.find(entry => entry.module === speechPlayerActions);
  if (!speech) throw Error("continuous_dialogue_profile_invalid");
  return {
    ...base,
    id: `${base.id}-continuous-dialogue`,
    plugins: base.plugins.map(entry => entry === speech ? { ...entry, module: continuousSpeechPlayerActions } : entry),
  };
}
