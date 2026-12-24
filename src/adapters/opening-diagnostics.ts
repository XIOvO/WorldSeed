// Do not send provider bodies, authored prompts, credentials or exception strings to the UI.
// Two model calls (up to 180 s each) and a separate minute for retrieval and queueing.
export const openingReviewTimeoutMs = 2 * 180_000 + 60_000;
const causes: Record<string, string> = {
  opening_model_unavailable: "未启用开局模型。可先用离线整理。",
  opening_review_invalid: "档案或旁白格式不完整，需要非空文本。",
  opening_profile_long: "模型生成的档案超过 6000 字。",
  opening_scene_long: "模型生成的开场旁白超过 600 字。",
  opening_deadline: `开局流程超过 ${openingReviewTimeoutMs / 60_000} 分钟，包含检索和生成。`,
  opening_unknown: "未能完成这一步，原因尚未确定。",
  opening_lookup_failed: "本地原作资料检索失败。",
  opening_repeat_lookup: "模型在检索后再次要求检索，未生成档案。",
  model_route_missing: "未给开局任务分配模型。",
  model_queue_full: "本地模型请求队列已满，请等待当前任务完成。",
  model_export_denied: "本地模型调用授权未通过。",
  model_call_limit: "本地模型调用次数已达上限。",
  model_budget_exceeded: "本地模型预算不足。",
  model_auth_failed: "接口拒绝了身份验证，请核对预设的密钥与访问权限。",
  model_quota_exhausted: "接口报告可用额度不足。",
  model_request_invalid: "接口拒绝了请求参数，请核对模型名称和参数支持情况。",
  model_rate_limited: "接口限流，请稍后重试。",
  model_unavailable: "模型端点暂时不可用。",
  model_content_blocked: "接口拦截了本次生成。",
  model_timeout: "接口请求超时。",
  pi_timeout: "超过单次模型调用时限。可调高开局预设的超时时间。",
  pi_cancelled: "模型请求已取消。",
  pi_input_too_large: "本地组装的开局提示超过长度上限。",
  pi_response_incomplete: "模型未完整结束输出，请核对输出上限与推理设置。",
  pi_response_empty: "模型未返回可读正文。",
  pi_response_invalid: "已收到回复，但无法识别为完整的开局 JSON。",
  pi_request_failed: "模型请求未成功，没有足够信息判断具体原因。",
  prompt_layout_invalid: "本地提示词编排校验失败。",
};
const stages = { initial: "首次生成", lookup: "原作检索", final: "检索后生成", check: "本地校验" };
type Stage = keyof typeof stages;
export class OpeningFailure extends Error {
  constructor(stage: Stage, code: string) {
    super(code);
    this.stage = stage;
  }
  readonly stage: Stage;
}
export function openingFailure(stage: Stage, err: unknown, signal?: AbortSignal) {
  const raw = err instanceof Error ? err.message : "";
  const code = signal?.aborted
    ? signal.reason?.name === "TimeoutError" ? "opening_deadline" : "pi_cancelled"
    : raw === "model_route_missing:opening"
      ? "model_route_missing"
      : Object.hasOwn(causes, raw)
        ? raw
        : stage === "lookup"
          ? "opening_lookup_failed"
          : "opening_unknown";
  return new OpeningFailure(stage, code);
}
export function describeOpeningFailure(err: unknown, elapsed: number) {
  const failure = err instanceof OpeningFailure ? err : openingFailure("check", err);
  const code = Object.hasOwn(causes, failure.message) ? failure.message : "opening_unknown";
  const tag = "opening_" + failure.stage + "_" + code;
  return {
    tag,
    error:
      stages[failure.stage] +
      "（" +
      (elapsed / 1000).toFixed(1) +
      " 秒）" +
      causes[code] +
      " 原文已保留。[" +
      code +
      "]",
  };
}

// Never infer missing data or close truncated objects. Only repair unambiguous formatting.
export function decodeOpening(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {}
  const s = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
  let out = "",
    quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted && c === "\\") {
      out += s.slice(i, i + 2);
      i++;
      continue;
    }
    if (c === '"') quoted = !quoted;
    if (quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && s[i + 1] === "\n") i++;
      out += "\\n";
      continue;
    }
    if (!quoted && c === ",") {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === "}" || s[j] === "]") continue;
    }
    out += c;
  }
  return JSON.parse(out);
}
