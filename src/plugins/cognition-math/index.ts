import type { PluginModule } from "../../sdk/index.ts";
import { COGNITION_MATH_V1, type CognitionMathV1 } from "../../sdk/services/cognition-math.ts";
const finite = (v: number, min: number, max = Infinity) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;
export const cognitionMath: PluginModule = { id: "cognition-math", version: "1.0.0", inject: [], provides: [COGNITION_MATH_V1], apply(ctx, config) {
  if (config !== null) throw Error("cognition_math_config_invalid");
  ctx.provide(COGNITION_MATH_V1, {
    weight(m, q, n) { if (![m, q, n].every(v => finite(v, 0, 1))) throw Error("cognition_math_invalid"); return 100 * m * q * n; },
    saturated(w, c) { if (!finite(w, 0) || !finite(c, 1)) throw Error("cognition_math_invalid"); return -c * Math.expm1(-w / c); },
    net(s, o) { if (!finite(s, 0) || !finite(o, 0)) throw Error("cognition_math_invalid"); return o - s; },
  } satisfies CognitionMathV1);
} };
