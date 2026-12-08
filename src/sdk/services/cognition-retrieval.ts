/** Read-only ranking of the current actor's optional cognition; no state or write handles. */
export const COGNITION_RETRIEVAL_V1 = "world.cognition-retrieval.v1";
export interface CognitionDocument {
  id: string;
  kind: "epistemic" | "belief" | "social";
  text: string;
  targetId?: string;
}
export interface CognitionQuery {
  actorId: string;
  location: string;
  visibleCharacterIds: readonly string[];
  playerText: string;
}
export interface CognitionHit { id: string; score: number; }
export interface CognitionRetrievalV1 {
  rank(query: Readonly<CognitionQuery>, documents: readonly CognitionDocument[], limit: number): readonly CognitionHit[];
}
