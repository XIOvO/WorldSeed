/** Text-only bridges. Native replies are buffered, then framed for Pi's streaming reader. */
const claude = "https://api.anthropic.com/v1";
const cohere = "https://api.cohere.ai/v2";
function anthropicHeaders(key: string) {
  return { "x-api-key": key, "anthropic-version": "2023-06-01" };
}
export function discovery(base: string, key?: string, embedding = false) {
  const endpoint =
    base === "https://api.deepseek.com/beta"
      ? "https://api.deepseek.com"
      : base === cohere
        ? "https://api.cohere.ai/v1"
        : base;
  const headers: Record<string, string> =
    base === claude ? anthropicHeaders(key ?? "") : key ? { Authorization: "Bearer " + key } : {};
  if (embedding && base === "https://openrouter.ai/api/v1")
    return { url: base + "/embeddings/models", headers };
  return { url: endpoint + "/models", headers };
}

// Prefer the standard interface. Only try legacy paths on the same local server.
export function localListFallback(base: string) {
  const { hostname, port, pathname, origin } = new URL(base);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname) || pathname !== "/v1") return;
  if (port === "11434") return origin + "/api/tags";
  if (port === "5002") return origin + "/v1/model/list";
}

type Message = { role: string; content: string | { type: string; text: string }[] };
type Block = { type: string; text: string };
type NativeReply = {
  content?: Block[];
  message?: { content?: Block[] };
  stop_reason?: string;
  finish_reason?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    tokens?: { input_tokens?: number; output_tokens?: number };
  };
};
export async function sendChat(transport: typeof fetch, input: RequestInfo | URL, init: RequestInit) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const anthropic = url === claude + "/chat/completions";
  if (!anthropic && url !== cohere + "/chat/completions") return transport(input, init);
  const body = JSON.parse(String(init.body));
  const messages: Message[] = body.messages;
  const headers = new Headers(init.headers);
  const params: Record<string, unknown> = {
    model: body.model,
    max_tokens: body.max_tokens ?? body.max_completion_tokens ?? 1024,
    stream: false,
  };
  if (anthropic) {
    const key = headers.get("authorization")?.replace(/^Bearer /i, "");
    if (!key) throw Error("key_required");
    headers.delete("authorization");
    for (const [k, v] of Object.entries(anthropicHeaders(key))) headers.set(k, v);
    const system: string[] = [];
    const turns = [];
    for (const m of messages) {
      const content =
        typeof m.content === "string"
          ? m.content
          : m.content
              .map((b) => {
                if (b.type !== "text") throw Error("unsupported_content");
                return b.text;
              })
              .join("\n");
      if (m.role === "system" || m.role === "developer") system.push(content);
      else turns.push({ role: m.role, content });
    }
    if (system.length) params.system = system.join("\n\n");
    params.messages = turns;
    if (body.temperature !== undefined) params.temperature = Math.min(1, body.temperature);
    else params.top_p = body.top_p;
  } else {
    params.messages = messages.map((m) => ({ ...m, role: m.role === "developer" ? "system" : m.role }));
    params.temperature = body.temperature;
    params.p = body.top_p;
    params.seed = body.seed;
    params.frequency_penalty = body.frequency_penalty;
    params.presence_penalty = body.presence_penalty;
  }
  const res = await transport(anthropic ? claude + "/messages" : cohere + "/chat", {
    ...init,
    headers,
    redirect: "error",
    body: JSON.stringify(params),
  });
  if (!res.ok) return new Response(null, { status: res.status });
  const data = (await res.json()) as NativeReply;
  const content = (data.content ?? data.message?.content ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  if (!content) throw Error("empty_model_reply");
  const tokens = data.usage?.tokens ?? data.usage;
  const usage = tokens
    ? { prompt_tokens: tokens.input_tokens, completion_tokens: tokens.output_tokens }
    : undefined;
  const message = { role: "assistant", content };
  const finish_reason =
    (data.stop_reason ?? data.finish_reason)?.toLowerCase() === "max_tokens" ? "length" : "stop";
  if (!body.stream) return Response.json({ model: body.model, choices: [{ message, finish_reason }], usage });
  const chunks: unknown[] = [{ choices: [{ index: 0, delta: message, finish_reason }] }];
  if (usage) chunks.push({ choices: [], usage });
  return new Response(
    chunks.map((c) => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}
