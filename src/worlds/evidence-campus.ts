import type { Json, PluginModule, WorldProfile } from "../sdk/index.ts";
import { cifCampus } from "./cif-campus.ts";
import { evidenceStore } from "../plugins/evidence/index.ts";
import { dialogueEvidence, DIALOGUE_EVIDENCE_PROJECTOR } from "../plugins/evidence-dialogue/index.ts";

/** Cold composition; source event vocabulary is explicit and replaceable by the profile. */
export function evidenceCampus(decision: { module: PluginModule; config: Json }): WorldProfile {
  const sources = [{ service: DIALOGUE_EVIDENCE_PROJECTOR, eventType: "talk.spoke" }];
  return { id: "evidence-campus", plugins: [...cifCampus(decision).plugins, { module: dialogueEvidence, config: null }, { module: evidenceStore(sources), config: { sources } }] };
}
