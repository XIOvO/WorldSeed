import type { PluginModule } from "../../sdk/index.ts";
import { ModelError } from "../../sdk/services/model-error.ts";
import { TYPED_DECISION_V1, normalizeTypedRequest, validateTypedResult, type TypedDecisionRequest, type TypedDecisionV1 } from "../../sdk/services/typed-decision.ts";

/** Test-only supplied synchronous fixture; no heuristic pretending to be a real model. */
export function mockTypedDecision(answer: (request: TypedDecisionRequest) => unknown): PluginModule {
  return {id:"typed-decision-mock",version:"1.0.0",inject:[],provides:[TYPED_DECISION_V1],apply(ctx,config) {
    if (config !== null) throw Error("typed_decision_mock_config_invalid");
    const shutdown = new AbortController(); ctx.effect(()=>()=>shutdown.abort());
    const service: TypedDecisionV1 = { async evaluate(input,signal) {
      if (shutdown.signal.aborted || signal?.aborted) throw new ModelError("typed_decision_cancelled",false);
      const request=normalizeTypedRequest(input);
      let output: unknown; try {output=answer(structuredClone(request));} catch {throw new ModelError("typed_decision_mock_failed",false);}
      if (shutdown.signal.aborted || signal?.aborted) throw new ModelError("typed_decision_cancelled",false);
      return validateTypedResult(request,output);
    } };
    ctx.provide(TYPED_DECISION_V1,service);
  } };
}
