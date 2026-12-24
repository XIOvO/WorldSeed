import { useEffect, useState } from "react";

type Status = {
  calendarNodes: number;
  package: null | { id: string; version: string; title: string; facts: number; cif: number };
  starts: { id: string; at: string; title: string }[];
};
type Proposal = {
  ticket: string;
  draft: {
    profile: string;
    scene: string;
    start: { place: string; at: string };
    questions: string[];
    relationships: {
      actor: string;
      shared: string;
      impression: string;
      contact: boolean;
      evidence: string;
    }[];
  };
};
type Capability = {
  id: string;
  description: string;
  fields: { name: string; options?: { label: string }[] }[];
};
async function request<T>(url: string, body?: object) {
  const response = await fetch(
    url,
    body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : undefined,
  );
  if (!response.ok) throw Error("请求未完成，请检查世界包、开局模型或重新生成已过期的方案。");
  return (await response.json()) as T;
}
function readNote(text: string) {
  try {
    return JSON.parse(text) as Record<string, string>;
  } catch {
    return {};
  }
}
const labels: Record<string, string> = {
  "navigation.move": "移动",
  "navigation.invite": "邀请同行",
  "time.wait": "等待",
  "dialogue.speak": "交谈",
};
export function WorldTools({ answers }: { answers?: Record<string, string> }) {
  const [status, setStatus] = useState<Status>();
  const [caps, setCaps] = useState<Capability[]>([]);
  const [proposal, setProposal] = useState<Proposal>();
  const [preset, pick] = useState("");
  const [mode, setMode] = useState("offline");
  const [name, setName] = useState((answers?.["family-name"] ?? "") + (answers?.["given-name"] ?? ""));
  const [text, setText] = useState("");
  const [id, setId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const fail = () => {
      if (alive) setError("读取世界包或当前行动失败。");
    };
    request<Status>("/api/wsp/status")
      .then((s) => {
        if (alive) {
          setStatus(s);
          pick(s.starts[0]?.id ?? "");
        }
      })
      .catch(fail);
    request<{ capabilities: Capability[] }>("/api/capabilities")
      .then((s) => {
        if (alive) setCaps(s.capabilities);
      })
      .catch(fail);
    return () => {
      alive = false;
    };
  }, []);
  async function submit() {
    if (busy || !status?.package) return;
    setBusy(true);
    setError("");
    try {
      if (proposal) {
        const result = await request<{ campaign: string }>("/api/opening/commit", {
          ticket: proposal.ticket,
          name,
        });
        setId(result.campaign);
        setProposal(undefined);
      } else {
        setProposal(
          await request<Proposal>("/api/opening/draft", {
            world: status.package.id,
            version: status.package.version,
            preset,
            mode,
            fields: { 姓名: name },
            text,
          }),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
      setProposal(undefined);
    } finally {
      setBusy(false);
    }
  }
  const life = readNote(answers?.["opening-life"] ?? "{}");
  return (
    <section style={{ display: "grid", gap: 14, lineHeight: 1.7, overflowWrap: "anywhere" }}>
      {answers && (
        <>
          <h3>开局档案</h3>
          <p style={{ whiteSpace: "pre-wrap" }}>{answers["opening-profile"] || name}</p>
          <p>
            {[
              life.identity,
              life.home && "住处 · " + life.home,
              life.routine,
              life.item && "起始物品 · " + life.item,
            ]
              .filter(Boolean)
              .join("　")}
          </p>
          {Object.entries(answers)
            .filter(([k]) => k.startsWith("known-"))
            .map(([k, v]) => {
              const r = readNote(v);
              return (
                <details key={k}>
                  <summary>
                    {r.actor} · {r.relation}
                    {r.contact ? " · 初始联系人" : ""}
                  </summary>
                  <p>{r.shared}</p>
                  <p>{r.impression}</p>
                </details>
              );
            })}
        </>
      )}
      <h3>当前行动</h3>
      <p>{caps.map((c) => labels[c.id] ?? c.description).join("　·　") || "暂无可用行动"}</p>
      <h3>世界资料</h3>
      <p>
        {status?.package
          ? status.package.title +
            " · " +
            status.package.version +
            " · " +
            status.calendarNodes +
            " 个日历节点 · " +
            status.package.facts +
            " 条事实 · " +
            status.package.cif +
            " 条人物资料"
          : status
            ? "当前使用内置世界"
            : "正在读取…"}
      </p>
      {!!status?.starts.length && (
        <details>
          <summary>独立 WSP 剧本</summary>
          <p>为独立运行器建立存档，不能从网页的「继续故事」读取。不会改动当前世界线。</p>
          {id ? (
            <p>
              创建成功。在项目目录打开 PowerShell 运行 <code>npm.cmd run world:campaign -- {id}</code>
            </p>
          ) : (
            <>
              <fieldset disabled={busy || !!proposal} style={{ display: "grid", gap: 10, border: 0 }}>
                <label>
                  开局预设
                  <select className="vn-select" value={preset} onChange={(e) => pick(e.target.value)}>
                    {status.starts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.at} · {s.title}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  姓名
                  <input
                    className="vn-field-input"
                    value={name}
                    maxLength={24}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  独立剧本设定
                  <textarea
                    className="vn-field-input"
                    value={text}
                    maxLength={4000}
                    onChange={(e) => setText(e.target.value)}
                  />
                </label>
                <select
                  aria-label="整理方式"
                  className="vn-select"
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                >
                  <option value="offline">离线整理</option>
                  <option value="model">调用 GM 模型</option>
                </select>
              </fieldset>
              {proposal && (
                <>
                  <p>
                    {proposal.draft.start.at} · {proposal.draft.start.place}
                  </p>
                  <p>{proposal.draft.profile}</p>
                  <p>{proposal.draft.scene}</p>
                  {proposal.draft.relationships.map((r) => (
                    <p key={r.actor}>
                      {r.actor} · {r.shared} {r.impression} {r.contact ? "加入联系人" : ""}（依据：
                      {r.evidence}）
                    </p>
                  ))}
                  <p>{proposal.draft.questions.join("　")}</p>
                  <button
                    className="vn-models-mini-btn"
                    disabled={busy}
                    onClick={() => setProposal(undefined)}
                  >
                    返回修改
                  </button>
                </>
              )}
              <button
                className="vn-models-mini-btn"
                disabled={busy || !name.trim() || !preset}
                onClick={() => void submit()}
              >
                {busy ? "处理中…" : proposal ? "确认创建独立存档" : "预览独立剧本"}
              </button>
            </>
          )}
        </details>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
