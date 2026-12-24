import { useCallback, useEffect, useRef, useState } from "react";

type Status = {
  level: "off" | "standard" | "detail";
  paused: boolean;
  session: string;
  turn: number;
  dropped: number;
  queued: number;
  totals: {
    calls: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    embeddingTokens: number;
    missingUsage: number;
    unpriced: number;
    costs: Record<string, number>;
  };
  files?: string[];
  record?: {
    path: string;
    save: number | null;
    afterSave?: number | null;
    ms?: number;
    error?: string;
    truncated?: boolean;
    note?: string;
    target?: string;
  };
};
const parts = (file: string) => file.split("_");
function label(file: string) {
  const [time, , turn] = parts(file);
  return new Date(Number(time)).toLocaleString() + " · #" + Number(turn);
}
export function Journal({ token }: { token: string | null }) {
  const [state, set] = useState<Status>();
  const [level, choose] = useState("standard");
  const [files, list] = useState<string[]>([]);
  const [group, selectGroup] = useState("");
  const [selected, select] = useState("");
  const [record, show] = useState<Status["record"]>();
  const [history, expand] = useState(false);
  const [busy, lock] = useState(false);
  const [note, edit] = useState("");
  const [error, warn] = useState("");
  const [marked, mark] = useState("");
  const seq = useRef(0);
  const request = useCallback(
    async (op: string, body: Record<string, string> = {}) => {
      const id = ++seq.current;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "X-WorldSeed-Debug": "journal",
      };
      if (token) headers.Authorization = "Bearer " + token;
      const r = await fetch("/api/debug/journal", {
        method: "POST",
        headers,
        body: JSON.stringify({ op, ...body }),
        cache: "no-store",
      });
      if (!r.ok) throw Error("日志操作失败，请刷新记录或检查启动地址。");
      const result: Status = await r.json();
      if (id === seq.current) set(result);
      return result;
    },
    [token],
  );
  useEffect(() => {
    if (busy) return;
    const refresh = () => void request("status").catch(() => warn("暂时无法获取日志状态"));
    refresh();
    const timer = setInterval(refresh, 4000);
    return () => clearInterval(timer);
  }, [request, busy]);
  async function act(op: string, file = "", filter = "") {
    lock(true);
    warn("");
    mark("");
    try {
      if (op === "list") {
        const result = await request("list");
        const rows = result.files ?? [];
        list(rows);
        expand(true);
        const session = filter || parts(rows[0] ?? "")[1] || "";
        selectGroup(session);
        file = rows.find((f) => parts(f)[1] === session) ?? "";
        select("");
        show(undefined);
        if (!file) return;
        op = "read";
      }
      if (op === "read") {
        const result = await request("read", { file });
        select(file);
        show(result.record);
        edit("");
      } else if (op === "mark") {
        const result = await request(op, { file, note });
        if (result.dropped !== state?.dropped) throw Error("备注写入失败，请检查本地目录。");
        edit("");
        mark("已标记 #" + Number(parts(file)[2]));
      } else {
        await request(op, { level });
        if (op === "start") {
          expand(false);
          show(undefined);
          select("");
        }
      }
    } catch (e) {
      warn(e instanceof Error ? e.message : "日志操作失败");
    } finally {
      lock(false);
    }
  }
  const t = state?.totals;
  const off = state?.level === "off";
  const sessions = [...new Set(files.map((f) => parts(f)[1]))];
  return (
    <section className="ws-journal" aria-label="游玩日志">
      <div className="line">
        <strong>游玩日志</strong>
        <span className="tag">
          {!state
            ? "连接中"
            : off
              ? "未记录"
              : state.paused
                ? "已暂停"
                : state.level === "detail"
                  ? "详细记录中"
                  : "标准记录中"}
        </span>
        {off ? (
          <>
            <select aria-label="记录级别" value={level} onChange={(e) => choose(e.target.value)}>
              <option value="standard">标准 · 操作与统计</option>
              <option value="detail">详细 · 含对白和角色记忆</option>
            </select>
            <button disabled={busy} onClick={() => void act("start")}>
              开始记录
            </button>
          </>
        ) : (
          state && (
            <>
              <button disabled={busy} onClick={() => void act(state.paused ? "resume" : "pause")}>
                {state.paused ? "继续" : "暂停"}
              </button>
              <button disabled={busy} onClick={() => void act("stop")}>
                结束记录
              </button>
            </>
          )
        )}
        <button disabled={busy} onClick={() => void act("list")}>
          {history ? "刷新历史" : "历史与标记"}
        </button>
        {history && <button onClick={() => expand(false)}>收起</button>}
      </div>
      {state && t && state.session && (
        <>
          <p>
            会话 {state.session.slice(0, 8)}　{state.turn} 次操作 · {t.calls} 次调用（含规则） · 待写入{" "}
            {state.queued}
          </p>
          <p>
            输入 {t.input}　输出 {t.output}　缓存读 / 写 {t.cacheRead} / {t.cacheWrite}　向量{" "}
            {t.embeddingTokens} tokens
          </p>
          <p>
            已计价部分{" "}
            {Object.entries(t.costs)
              .map(([unit, c]) => c.toFixed(6) + " " + unit)
              .join(" · ") || "暂无报价"}
            　未计价 {t.unpriced} 次 · 缺用量 {t.missingUsage} 次
          </p>
        </>
      )}
      <small>
        只存本机 data/debug-journal，最多 500 条、64
        MiB。详细记录包含提示词和私人剧情，请勿公开。按操作开始时的级别记录。
      </small>
      {Boolean(state?.dropped) && <p role="alert">有 {state?.dropped} 条未写入，请检查本地目录。</p>}
      {error && <p role="alert">{error}</p>}
      {history && (
        <div>
          {!files.length ? (
            <p>还没有记录。开始记录后回到游戏进行操作，再刷新历史。</p>
          ) : (
            <>
              <div className="line">
                <select
                  disabled={busy}
                  aria-label="会话"
                  value={group}
                  onChange={(e) => void act("list", "", e.target.value)}
                >
                  {sessions.map((id) => (
                    <option key={id} value={id}>
                      会话 {id.slice(0, 8)}
                    </option>
                  ))}
                </select>
                <select
                  disabled={busy}
                  aria-label="操作"
                  value={selected}
                  onChange={(e) => void act("read", e.target.value)}
                >
                  {files
                    .filter((f) => parts(f)[1] === group)
                    .map((f) => (
                      <option value={f} key={f}>
                        {label(f)}
                      </option>
                    ))}
                </select>
              </div>
              {record && (
                <>
                  <p>
                    存档 #{record.save ?? "—"}{" "}
                    {record.afterSave != null &&
                      record.afterSave !== record.save &&
                      " → #" + record.afterSave}{" "}
                    · {record.path} {record.ms != null && record.ms + " ms"} {record.error}{" "}
                    {record.truncated && "该条超过 2 MiB，仅保留摘要"}
                  </p>
                  {record.target ? (
                    <>
                      <p>{record.note}</p>
                      <button disabled={busy} onClick={() => void act("read", record.target)}>
                        查看原操作
                      </button>
                    </>
                  ) : (
                    <div className="line">
                      <input
                        value={note}
                        maxLength={500}
                        placeholder="例如：忘记昨天的约定"
                        onChange={(e) => edit(e.target.value)}
                      />
                      <button disabled={busy || !note.trim()} onClick={() => void act("mark", selected)}>
                        标记此操作
                      </button>
                      {marked}
                    </div>
                  )}
                  <details>
                    <summary>查看记录详情</summary>
                    <pre>{JSON.stringify(record, null, 2)}</pre>
                  </details>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
