import type { Json } from "../index.ts";
import { ModelError } from "./model-error.ts";

export const TYPED_DECISION_V1 = "world.typed-decision.v1";
export type DecisionQuestion =
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "boolean"; instructions: string; criteria?: { true: string; false: string } }
  | { type: "score"; instructions: string; criteria: string[] };
export interface TypedDecisionRequest { state: Json; questions: Record<string, DecisionQuestion>; }
export type DecisionAnswer =
  | { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
  | { type: "boolean"; probability: number }
  | { type: "score"; score: number; confidence: number; probabilities?: Record<string, number> };
export interface TypedDecisionResult { model: string; answers: Record<string, DecisionAnswer>; usage?: { inputTokens: number; outputTokens: number }; }
export interface TypedDecisionV1 { evaluate(request: TypedDecisionRequest, signal?: AbortSignal): Promise<TypedDecisionResult>; }

const fail = (code: string): never => { throw new ModelError(code, false); };
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const id = (x: string) => /^[A-Za-z0-9_-]{1,64}$/.test(x) && !["__proto__", "prototype", "constructor"].includes(x);
const str = (x: unknown, max: number): x is string => typeof x === "string" && !!x.trim() && x.length <= max;
const prob = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1;
const count = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const keys = (x: Record<string, unknown>, allowed: string[]) => Object.keys(x).every(k => allowed.includes(k));
function copyJson(x: unknown, depth = 0, budget = { nodes: 0 }): Json {
  if (++budget.nodes > 4096 || depth > 16) return fail("typed_decision_request_invalid");
  if (x === null || typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x))) return x;
  if (Array.isArray(x)) return Array.from(x, v => copyJson(v, depth + 1, budget));
  if (record(x)) return Object.fromEntries(Object.entries(x).map(([k,v]) => [k, copyJson(v, depth + 1, budget)]));
  return fail("typed_decision_request_invalid");
}

/** Common bounded portable subset, not provider-specific or a game authority. */
export function normalizeTypedRequest(input: unknown): TypedDecisionRequest {
  if (!record(input) || !keys(input, ["state", "questions"]) || !record(input.questions) || !(typeof input.state === "string" || record(input.state) || Array.isArray(input.state))) return fail("typed_decision_request_invalid");
  const state = copyJson(input.state), questions = Object.entries(input.questions);
  if (!questions.length || questions.length > 8) return fail("typed_decision_request_invalid");
  const normalized: [string, DecisionQuestion][] = [];
  for (const [name, q] of questions) {
    if (!id(name) || !record(q) || !keys(q, ["type", "instructions", "criteria"]) || !str(q.instructions, 1800)) return fail("typed_decision_request_invalid");
    if (q.type === "choice") {
      if (!record(q.criteria)) return fail("typed_decision_request_invalid");
      const options = Object.entries(q.criteria);
      if (options.length < 2 || options.length > 20 || options.some(([k,v]) => !id(k) || !str(v, 500))) return fail("typed_decision_request_invalid");
      normalized.push([name, { type: "choice", instructions: q.instructions, criteria: Object.fromEntries(options) as Record<string,string> }]);
    } else if (q.type === "boolean") {
      if (q.criteria !== undefined && (!record(q.criteria) || !keys(q.criteria, ["true", "false"]) || !str(q.criteria.true, 500) || !str(q.criteria.false, 500))) return fail("typed_decision_request_invalid");
      normalized.push([name, { type: "boolean", instructions: q.instructions, ...(q.criteria === undefined ? {} : { criteria: { true: q.criteria.true, false: q.criteria.false } as {true:string;false:string} }) }]);
    } else if (q.type === "score") {
      if (!Array.isArray(q.criteria) || q.criteria.length < 2 || q.criteria.length > 10 || !Array.from(q.criteria).every(v => str(v, 500)) || new Set(q.criteria).size !== q.criteria.length) return fail("typed_decision_request_invalid");
      normalized.push([name, { type: "score", instructions: q.instructions, criteria: [...q.criteria] }]);
    } else return fail("typed_decision_request_invalid");
    if (q.criteria !== undefined && JSON.stringify(q.criteria).length > 2000) return fail("typed_decision_request_invalid");
  }
  const result = { state, questions: Object.fromEntries(normalized) };
  if (JSON.stringify(result).length > 16_000) return fail("typed_decision_request_invalid");
  return result;
}

export function validateTypedResult(request: TypedDecisionRequest, input: unknown): TypedDecisionResult {
  const invalid = () => fail("typed_decision_response_invalid");
  if (!record(input) || !str(input.model, 160) || !record(input.answers)) return invalid();
  const names = Object.keys(request.questions);
  if (Object.keys(input.answers).length !== names.length || names.some(n => !Object.hasOwn(input.answers as object, n))) return invalid();
  const distribution = (raw: unknown, expected: string[]) => {
    if (!record(raw) || Object.keys(raw).length !== expected.length || expected.some(k => !Object.hasOwn(raw,k) || !prob(raw[k]))) return invalid();
    const values = Object.fromEntries(expected.map(k => [k,raw[k] as number]));
    // Providers may round displayed probabilities; do not renormalize or convert confidence.
    if (Math.abs(Object.values(values).reduce((a,b) => a+b,0)-1) > 0.05) return invalid();
    return values;
  };
  const answers: [string, DecisionAnswer][] = [];
  for (const n of names) {
    const q = request.questions[n], a = input.answers[n];
    if (!record(a) || a.type !== q.type) return invalid();
    if (q.type === "boolean") {
      if (!prob(a.probability)) return invalid();
      answers.push([n,{type:"boolean",probability:a.probability}]);
    } else if (q.type === "choice") {
      if (typeof a.choice !== "string" || !Object.hasOwn(q.criteria,a.choice) || !prob(a.confidence)) return invalid();
      const probabilities = distribution(a.probabilities,Object.keys(q.criteria));
      if (probabilities[a.choice] < Math.max(...Object.values(probabilities))) return invalid();
      answers.push([n,{type:"choice",choice:a.choice,probabilities,confidence:a.confidence}]);
    } else {
      if (typeof a.score !== "number" || !Number.isFinite(a.score) || a.score < 0 || a.score > q.criteria.length-1 || !prob(a.confidence)) return invalid();
      const probabilities = a.probabilities === undefined ? undefined : distribution(a.probabilities,q.criteria.map((_,i)=>String(i)));
      answers.push([n,{type:"score",score:a.score,confidence:a.confidence,...(probabilities ? {probabilities} : {})}]);
    }
  }
  let usage: TypedDecisionResult["usage"];
  if (input.usage !== undefined) {
    if (!record(input.usage) || !count(input.usage.inputTokens) || !count(input.usage.outputTokens)) return invalid();
    usage={inputTokens:input.usage.inputTokens,outputTokens:input.usage.outputTokens};
  }
  return {model:input.model,answers:Object.fromEntries(answers),...(usage ? {usage} : {})};
}
