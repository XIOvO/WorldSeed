import type { WorldProfile } from "../sdk/index.ts";
import { playerActionInterpreter } from "../plugins/player-action-interpreter/index.ts";

/** Optional cold composition; old profiles retain the original command path. */
export function interpretedWorld(base:WorldProfile, provider:WorldProfile["plugins"][number]):WorldProfile {
  return {id:`${base.id}-interpreted`,plugins:[...base.plugins,provider,{module:playerActionInterpreter,config:null}]};
}
