import type { AgentObservation } from "./agent.ts";
import type { EventEvidenceRecord } from "./evidence-events.ts";

export const PERCEPTION_V1 = "world.perception.v1";
export const RECORD_RECOGNITION = "cognition.recognize";
export type RecognitionUpdate = {
  observerId: string; targetId: string; evidenceId: string;
  recognized: boolean;
};

/** Per-observer snapshot. The host and action coordinator retain canonical identifiers. */
export interface PerceptionV1 {
  view(observerId: string): {
    recognizes(targetId: string): boolean;
    label(id: string): string;
    evidence(record: EventEvidenceRecord): EventEvidenceRecord;
  };
}

export function projectObservation(view: ReturnType<PerceptionV1["view"]>, o: AgentObservation): AgentObservation {
  const visibleCharacterIds = o.scene.visibleCharacterIds.map(view.label);
  if (new Set(visibleCharacterIds).size !== visibleCharacterIds.length) throw Error("perception_label_collision");
  return {
    ...o, scene: { ...o.scene, visibleCharacterIds },
    recentPublicDialogue: o.recentPublicDialogue.map(t => ({ ...t, character: view.label(t.character) })),
    ...(o.provisionalDialogue ? { provisionalDialogue: o.provisionalDialogue.map(t => ({ ...t, speaker: view.label(t.speaker) })) } : {}),
  };
}
