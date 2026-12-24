import { useEffect, useRef, useState } from "react";
import { api } from "../../api.ts";

type Props = {
  kind: "llm" | "embedding";
  provider: string;
  baseUrl: string;
  savedUrl?: string;
  saved: boolean;
  secret: string;
  value: string;
  onSelect(id: string): void;
};

// Share in-flight discovery across presets without caching credentials or results.
const pending = new Map<string, ReturnType<typeof api.listModels>>();
export function ModelPicker({
  kind,
  provider,
  baseUrl,
  savedUrl,
  saved,
  secret,
  value,
  onSelect,
}: Props) {
  const [refresh, setRefresh] = useState(0);
  const manual = useRef(false);
  const [models, setModels] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [loading, busy] = useState(false);
  const url = (baseUrl ?? "").trim().replace(/\/+$/, "");
  useEffect(() => {
    let live = true;
    setModels([]);
    setStatus("");
    busy(false);
    const requested = manual.current;
    manual.current = false;
    if (!url) return;
    if (!requested && secret.trim()) {
      setStatus("保存后自动拉取，或点击刷新列表试用新密钥");
      return;
    }
    const useSaved =
      saved && savedUrl?.replace(/\/+$/, "") === url && !secret.trim();
    const timer = setTimeout(
      async () => {
        busy(true);
        const key = JSON.stringify([kind, provider, url]);
        try {
          const existing = useSaved ? pending.get(key) : undefined;
          const request =
            existing ??
            api.listModels(
              kind,
              provider,
              url,
              secret.trim(),
              AbortSignal.timeout(16000),
            );
          if (useSaved && !existing) pending.set(key, request);
          try {
            const result = await request;
            if (!live) return;
            setModels(result.models);
            setStatus(
              result.reason ??
                (result.models.length ? "" : "供应商未返回模型，可手动填写"),
            );
          } finally {
            if (pending.get(key) === request) pending.delete(key);
          }
        } catch (error) {
          if (live) setStatus(error instanceof Error && error.message.startsWith("当前后端")
            ? error.message
            : error instanceof Error && error.name === "TimeoutError"
              ? "连接超时，请检查网络后重试"
              : "无法连接模型列表接口，请检查本地服务和端口");
        } finally {
          if (live) busy(false);
        }
      },
      requested ? 0 : 350,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [kind, provider, url, secret, saved, savedUrl, refresh]);
  return (
    <div className="ws-model-picker">
      <select
        className="vn-select"
        aria-label="可用模型"
        value={models.includes(value) ? value : ""}
        disabled={!models.length || loading}
        onChange={(e) => {
          if (e.target.value) onSelect(e.target.value);
        }}
      >
        <option value="">
          {loading
            ? "正在拉取…"
            : models.length
              ? "可用模型（" + models.length + "）"
              : "选择模型"}
        </option>
        {models.map((id) => (
          <option key={id} value={id}>
            {id}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="vn-models-mini-btn"
        disabled={!url || loading}
        onClick={() => {
          manual.current = true;
          setRefresh((x) => x + 1);
        }}
      >
        刷新列表
      </button>
      {status && <small role="status">{status}</small>}
    </div>
  );
}

