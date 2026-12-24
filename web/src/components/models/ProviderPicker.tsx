import { useState } from "react";
// Provider families from SillyTavern's chat and textgen menus. Textgen requires
// a server exposing Chat Completions. No credentials or model IDs in templates.
type Template = [string, string, boolean?, string?];
const groups: Record<string, Template[]> = {
  国内服务: [
    ["DeepSeek", "https://api.deepseek.com"],
    ["硅基流动 · 中国", "https://api.siliconflow.cn/v1", true],
    ["通义千问 · 百炼", "https://dashscope.aliyuncs.com/compatible-mode/v1", true],
    ["智谱 GLM", "https://open.bigmodel.cn/api/paas/v4", true],
    ["Kimi · 中国", "https://api.moonshot.cn/v1"],
    ["MiniMax · 中国", "https://api.minimaxi.com/v1"],
    ["火山方舟", "https://ark.cn-beijing.volces.com/api/v3", false, "可手填推理接入点 ID"],
    ["百度千帆", "https://qianfan.baidubce.com/v2", true],
  ],
  国际服务: [
    ["OpenAI", "https://api.openai.com/v1", true],
    [
      "Claude",
      "https://api.anthropic.com/v1",
      false,
      "原生 Messages · 整段返回，温度与 top_p 同时设置时优先温度",
    ],
    ["Cohere", "https://api.cohere.ai/v2", false, "原生 Chat V2 · 整段返回"],
    ["Gemini", "https://generativelanguage.googleapis.com/v1beta/openai", true],
    ["Mistral", "https://api.mistral.ai/v1", true],
    ["AI21", "https://api.ai21.com/studio/v1"],
    ["Perplexity", "https://api.perplexity.ai"],
    ["Groq", "https://api.groq.com/openai/v1"],
    ["xAI", "https://api.x.ai/v1"],
    ["Moonshot", "https://api.moonshot.ai/v1"],
    ["Z.ai", "https://api.z.ai/api/paas/v4"],
    ["Z.ai Coding", "https://api.z.ai/api/coding/paas/v4"],
    ["MiniMax", "https://api.minimax.io/v1"],
    ["硅基流动 · 国际", "https://api.siliconflow.com/v1", true],
    ["Azure OpenAI", "https://RESOURCE.openai.azure.com/openai/v1", true, "填资源名，模型填部署名"],
    [
      "Vertex AI",
      "https://us-central1-aiplatform.googleapis.com/v1/projects/RESOURCE/locations/us-central1/endpoints/openapi",
      false,
      "填项目 ID，使用临时 OAuth 令牌，需自行续期",
    ],
    [
      "Workers AI",
      "https://api.cloudflare.com/client/v4/accounts/RESOURCE/ai/v1",
      true,
      "填 Cloudflare 账户 ID 和 API 令牌",
    ],
  ],
  聚合与托管: [
    ["OpenRouter", "https://openrouter.ai/api/v1", true],
    ["Chutes", "https://llm.chutes.ai/v1"],
    ["ElectronHub", "https://api.electronhub.ai/v1"],
    ["NanoGPT", "https://nano-gpt.com/api/v1"],
    ["AIMLAPI", "https://api.aimlapi.com/v1"],
    ["Pollinations", "https://gen.pollinations.ai/v1"],
    ["Fireworks", "https://api.fireworks.ai/inference/v1", true],
    ["CometAPI", "https://api.cometapi.com/v1"],
    ["Together AI", "https://api.together.xyz/v1", true],
    ["Featherless", "https://api.featherless.ai/v1"],
    ["Hugging Face", "https://router.huggingface.co/v1"],
    ["Infermatic", "https://api.totalgpt.ai/v1"],
    ["DreamGen", "https://dreamgen.com/api/openai/v1"],
    ["Mancer", "https://neuro.mancer.tech/oai/v1"],
    ["Jina", "https://api.jina.ai/v1", true],
  ],
  本地兼容服务: [
    ["Ollama", "http://127.0.0.1:11434/v1", true],
    ["LM Studio", "http://127.0.0.1:1234/v1", true],
    ["llama.cpp", "http://127.0.0.1:8080/v1", true],
    ["vLLM / Aphrodite", "http://127.0.0.1:8000/v1", true],
    ["Oobabooga", "http://127.0.0.1:5000/v1"],
    ["KoboldCpp", "http://127.0.0.1:5001/v1"],
    ["TabbyAPI", "http://127.0.0.1:5002/v1"],
  ],
};
export function ProviderPicker({
  url = "",
  embedding = false,
  onPick,
}: {
  url?: string;
  embedding?: boolean;
  onPick: (base: string) => void;
}) {
  const [pending, setPending] = useState<Template>();
  const [resource, setResource] = useState("");
  const entries = Object.entries(groups).map(([group, items]) => ({
    group,
    items: items.filter(([name, , vector]) => (embedding ? vector : name !== "Jina")),
  }));
  const all = entries.flatMap((g) => g.items);
  const active =
    pending ??
    all.find(([, base]) => {
      const [prefix, suffix] = base.split("RESOURCE");
      const clean = url.replace(/\/+$/, "");
      return suffix ? clean.startsWith(prefix) && clean.endsWith(suffix) : clean === base;
    });
  return (
    <div className="vn-models-field">
      <span>供应商模板 · 更改地址后请重新填写密钥</span>
      <select
        aria-label="供应商模板"
        className="vn-select"
        value={active?.[0] ?? ""}
        onChange={(e) => {
          const item = all.find(([name]) => name === e.target.value);
          setResource("");
          if (item?.[1].includes("RESOURCE")) {
            onPick("");
            setPending(item);
            return;
          }
          setPending(undefined);
          onPick(item?.[1] ?? "");
        }}
      >
        <option value="">自定义 OpenAI 兼容地址</option>
        {entries.map(
          ({ group, items }) =>
            items.length > 0 && (
              <optgroup key={group} label={group}>
                {items.map(([name]) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </optgroup>
            ),
        )}
      </select>
      <small>
        {active?.[3] ??
          (url.startsWith("http://") ? "请核对本地服务端口，可免密钥连接" : "列表不可用时可手填模型 ID")}
      </small>
      {pending && (
        <div>
          <input
            className="vn-models-input"
            placeholder="资源名或 ID"
            value={resource}
            onChange={(e) => setResource(e.target.value)}
          />
          <button
            type="button"
            className="vn-models-mini-btn"
            disabled={!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(resource)}
            onClick={() => {
              onPick(pending[1].replace("RESOURCE", resource));
              setPending(undefined);
            }}
          >
            应用地址
          </button>
          <small>请应用地址后再输入密钥</small>
        </div>
      )}
    </div>
  );
}
