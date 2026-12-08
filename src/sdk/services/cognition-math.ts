export const COGNITION_MATH_V1 = "world.cognition-math.v1";
/** Pure arithmetic: does not receive identity, evidence, or a commit handle. */
export interface CognitionMathV1 {
  weight(diagnosticity: number, credibility: number, novelty: number): number;
  saturated(weight: number, capacity: number): number;
  net(support: number, opposition: number): number;
}
