/** A safe, model-neutral error. Never include provider bodies, prompts or credentials. */
export class ModelError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly providerCode?: string;
  constructor(code: string, retryable: boolean, httpStatus?: number, providerCode?: string) {
    super(code); this.name = "ModelError";
    this.code = code; this.retryable = retryable; this.httpStatus = httpStatus; this.providerCode = providerCode;
  }
}
export const MODEL_RETRY_V1 = "world.model-retry.v1";
export interface ModelRetryV1 { run<T>(attempt: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>; }

const knownCodes = new Set(["rate_limit_exceeded", "too_many_requests", "resource_exhausted", "quota_exceeded", "insufficient_quota", "payment_required", "billing_hard_limit_reached", "authentication", "unauthenticated", "permission_denied", "invalid_api_key", "model_not_found", "not_found", "invalid_request", "invalid_argument", "failed_precondition", "service_unavailable", "unavailable", "api_error", "internal", "deadline_exceeded", "cancelled", "econnreset", "econnrefused", "etimedout", "eai_again", "enotfound", "network_error"]);
const quota = new Set(["quota_exceeded", "insufficient_quota", "payment_required", "billing_hard_limit_reached"]);
const auth = new Set(["authentication", "unauthenticated", "permission_denied", "invalid_api_key"]);
const transient = new Set(["rate_limit_exceeded", "too_many_requests", "service_unavailable", "unavailable", "api_error", "internal", "deadline_exceeded", "econnreset", "econnrefused", "etimedout", "eai_again", "enotfound", "network_error"]);
const asRecord = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" ? value as Record<string, unknown> : {};
const statusOf = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599 ? value : undefined;
const safeCode = (value: unknown) => typeof value === "string" && knownCodes.has(value.toLowerCase()) ? value.toLowerCase() : undefined;

/** SDK status/code first; Pi's formatted failure is a limited fallback, never forwarded raw. */
export function classifyModelError(error: unknown, formatted?: string): ModelError {
  if (error instanceof ModelError) return error;
  const top = asRecord(error), nested = asRecord(top.error), metadata = asRecord(top.$metadata);
  let status = statusOf(top.status) ?? statusOf(top.statusCode) ?? statusOf(metadata.httpStatusCode) ?? statusOf(nested.code);
  let providerCode = safeCode(nested.code) ?? safeCode(nested.status) ?? safeCode(top.code) ?? safeCode(top.status);
  // Pi AI may only return a formatted string. Parse known status/code fields, not arbitrary numbers or diagnostic text.
  const raw = (formatted ?? (typeof top.message === "string" ? top.message : "")).slice(0, 8000);
  if (!status) {
    const match = /^(?:\d{3}\b|HTTP\s+\d{3}\b|[A-Za-z0-9 _-]+\s*\(\d{3}\):)/i.exec(raw.trim());
    if (match) status = statusOf(Number(match[0].match(/\d{3}/)?.[0]));
  }
  if (!providerCode) {
    const match = /"(?:code|status|type)"\s*:\s*"([A-Za-z0-9_]+)"/g;
    for (const item of raw.matchAll(match)) { const code = safeCode(item[1]); if (code && (quota.has(code) || auth.has(code) || !providerCode)) providerCode = code; }
  }
  if (!status) { const match = /"code"\s*:\s*(\d{3})\b/.exec(raw); if (match) status = statusOf(Number(match[1])); }
  const make = (code: string, retryable: boolean) => new ModelError(code, retryable, status, providerCode);
  if (top.name === "AbortError" || providerCode === "cancelled" || status === 499) return make("pi_cancelled", false);
  if (status === 402 || (providerCode && quota.has(providerCode))) return make("model_quota_exhausted", false);
  if (status === 401 || status === 403 || (providerCode && auth.has(providerCode))) return make("model_auth_failed", false);
  if (status === 400 || status === 404 || status === 422 || providerCode === "invalid_request" || providerCode === "invalid_argument" || providerCode === "failed_precondition" || providerCode === "model_not_found" || providerCode === "not_found") return make("model_request_invalid", false);
  if (status === 429) return make("model_rate_limited", providerCode === "rate_limit_exceeded" || providerCode === "too_many_requests"); // ambiguous quota: fail closed
  if (status === 408 || status === 504 || top.name === "TimeoutError" || providerCode === "deadline_exceeded") return make("model_timeout", true);
  if (status === 500 || status === 502 || status === 503 || (providerCode && transient.has(providerCode))) return make("model_unavailable", true);
  return make("pi_request_failed", false);
}
