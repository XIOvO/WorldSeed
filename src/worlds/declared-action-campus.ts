import type {WorldProfile} from "../sdk/index.ts";
import {PLAYER_ACTION_INTERPRETER_V1} from "../sdk/services/player-action.ts";
import {declaredActionInterpreter} from "../plugins/player-action-interpreter/declared.ts";
import {navigationPlayerActions,timePlayerActions,speechPlayerActions,NAV_ACTIONS,TIME_ACTIONS,SPEECH_ACTIONS} from "../plugins/player-action-standard/index.ts";

/** Explicit composition root: extra domain services are selected by profile, not a global registry. */
export function declaredActionWorld(base:WorldProfile,additionalServices:readonly string[]=[],standard=true):WorldProfile{
  const builtins=standard?[NAV_ACTIONS,TIME_ACTIONS,SPEECH_ACTIONS]:[],services=[...builtins,...additionalServices];
  const plugins=[...base.plugins.filter(p=>!p.module.provides.includes(PLAYER_ACTION_INTERPRETER_V1)),...(standard?[{module:navigationPlayerActions,config:null},{module:timePlayerActions,config:null},{module:speechPlayerActions,config:null}]:[]),{module:declaredActionInterpreter(services),config:{services}}];
  return {id:`${base.id}-declared-actions`,plugins};
}
