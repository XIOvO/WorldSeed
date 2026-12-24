import type { ExtraSetting } from "../api.ts";

export function ExtraSettingsReview({
  source,
  rows,
  cast,
  conflicts,
  onChange,
}: {
  source: string;
  rows: ExtraSetting[];
  cast: string[];
  conflicts: string[];
  onChange: (rows: ExtraSetting[]) => void;
}) {
  function patch(index: number, changes: Partial<ExtraSetting>) {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...changes } : row)));
  }
  return (
    <section
      style={{
        display: "grid",
        gap: 12,
        marginBlock: 18,
        padding: 16,
        border: "1px solid #829ab844",
        borderRadius: 14,
      }}
    >
      <strong>额外设定 · 确认后仅对本存档生效</strong>
      <details>
        <summary>对照原文</summary>
        <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{source}</p>
      </details>
      <small>核对 GM 的理解和知情范围。期望只供 GM 安排，不会直接变成已发生的事。</small>
      {conflicts.map((c, i) => (
        <div className="vn-error" key={i}>
          {c}
        </div>
      ))}
      {rows.map((row, i) => {
        const scope = row.knownBy.includes("*") ? "公开" : row.knownBy.join("、") || "仅 GM";
        return (
          <div
            key={i}
            style={{ display: "grid", gap: 8, paddingBlock: 10, borderTop: "1px solid #829ab844" }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <select
                value={row.kind}
                aria-label={"设定类型" + (i + 1)}
                onChange={(e) =>
                  patch(i, { kind: e.target.value === "fact" ? "fact" : "wish", knownBy: [] })
                }
              >
                <option value="fact">既定事实</option>
                <option value="wish">期望 · 仅 GM</option>
              </select>
              <button
                type="button"
                className="vn-models-mini-btn"
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
              >
                移除
              </button>
            </div>
            <textarea
              className="vn-field-input"
              aria-label={"设定内容" + (i + 1)}
              rows={2}
              style={{ height: "auto", resize: "vertical" }}
              maxLength={4000}
              value={row.text}
              onChange={(e) => patch(i, { text: e.target.value })}
            />
            {row.kind === "fact" && (
              <details>
                <summary style={{ cursor: "pointer" }}>知情范围 · {scope}</summary>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", paddingBlock: 8 }}>
                  <button
                    type="button"
                    className="vn-models-mini-btn"
                    onClick={() => patch(i, { knownBy: [] })}
                  >
                    仅 GM
                  </button>
                  <button
                    type="button"
                    className="vn-models-mini-btn"
                    onClick={() => patch(i, { knownBy: ["*"] })}
                  >
                    全员知晓
                  </button>
                  {cast.map((name) => (
                    <label key={name}>
                      <input
                        type="checkbox"
                        checked={row.knownBy.includes(name)}
                        onChange={(e) =>
                          patch(i, {
                            knownBy: e.target.checked
                              ? [...row.knownBy.filter((x) => x !== "*"), name]
                              : row.knownBy.filter((x) => x !== name),
                          })
                        }
                      />
                      {name}
                    </label>
                  ))}
                </div>
              </details>
            )}
          </div>
        );
      })}
      {!rows.length && (
        <small>全部移除后，原文只作存档备查，不再作为 GM 后续设定。请同时核对档案与旁白。</small>
      )}
      <button
        type="button"
        className="vn-models-mini-btn"
        disabled={rows.length >= 24}
        onClick={() => onChange([...rows, { kind: "fact", text: "", knownBy: [] }])}
      >
        补充遗漏内容
      </button>
      {rows.some((r) => !r.text.trim()) && <small role="alert">请填写空白设定或移除该条。</small>}
      {JSON.stringify(rows).length > 6000 && (
        <small role="alert">设定与知情范围过长，请缩短或合并条目。</small>
      )}
      <small>若更改了事实，请同步核对开场、关系和私人档案。返回编辑原文可以重新生成。</small>
    </section>
  );
}
