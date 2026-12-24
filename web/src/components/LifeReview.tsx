import type { StartReview } from "../api.ts";

export function LifeReview({
  draft,
  change,
  disabled,
}: {
  draft: StartReview;
  change: (next: StartReview) => void;
  disabled: boolean;
}) {
  const options = draft.options;
  if (!options) return null;
  const links = draft.relationships;
  const free = options.actors.filter((a) => !links.some((r) => r.actor === a.name));
  const present = options.actors.filter((a) => a.location === draft.location);
  return (
    <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: "14px 0", minWidth: 0 }}>
      <legend>生活环境与起点</legend>
      <div className="vn-models-grid-2">
        <label className="vn-field">
          身份
          <input
            className="vn-field-input"
            maxLength={120}
            value={draft.identity}
            onChange={(e) => change({ ...draft, identity: e.target.value })}
          />
        </label>
        {(["location", "home", "item"] as const).map((key) => (
          <label key={key} className="vn-field">
            {{ location: "起始地点", home: "住处", item: "额外携带物品" }[key]}
            <select
              className="vn-select"
              value={draft[key]}
              onChange={(e) => change({ ...draft, [key]: e.target.value })}
            >
              {key !== "location" && <option value="">未指定</option>}
              {(key === "item" ? options.items : options.locations).map((place) => (
                <option key={place}>{place}</option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <small>在场角色 · {present.map((a) => a.name).join("、") || "独处"}。调整起点后请同步核对旁白。</small>
      <label className="vn-field">
        生活安排
        <textarea
          className="vn-field-input"
          maxLength={400}
          value={draft.routine}
          onChange={(e) => change({ ...draft, routine: e.target.value })}
        />
      </label>
      <h3>开局前已认识的人</h3>
      <p>每人仅获得自己的关系、共同经历和印象。原文用于核对，不向角色公开。</p>
      {links.map((r, i) => {
        const update = (patch: Partial<typeof r>) =>
          change({ ...draft, relationships: links.map((x, j) => (j === i ? { ...r, ...patch } : x)) });
        return (
          <div className="vn-models-item" key={r.actor}>
            <strong>{r.actor}</strong>
            <label>
              <input
                type="checkbox"
                checked={r.contact}
                onChange={(e) => update({ contact: e.target.checked })}
              />{" "}
              加入手机联系人
            </label>
            {(["relation", "shared", "impression", "evidence"] as const).map((k) => (
              <label className="vn-field" key={k}>
                {
                  {
                    relation: "关系",
                    shared: "共同经历与对方知道的事实",
                    impression: "对方的印象",
                    evidence: "依据 · 从原始设定摘录含角色姓名或名字的原句",
                  }[k]
                }
                <textarea
                  className="vn-field-input"
                  required={k === "relation" || k === "evidence"}
                  maxLength={{ relation: 100, shared: 400, impression: 180, evidence: 400 }[k]}
                  value={r[k]}
                  onChange={(e) => update({ [k]: e.target.value })}
                />
              </label>
            ))}
            <button
              type="button"
              className="vn-models-mini-btn"
              onClick={() => change({ ...draft, relationships: links.filter((x) => x !== r) })}
            >
              移除此关系
            </button>
          </div>
        );
      })}
      {free.length > 0 && (
        <select
          className="vn-select"
          value=""
          aria-label="补充关系"
          onChange={(e) => {
            const actor = e.target.value;
            if (actor)
              change({
                ...draft,
                relationships: [
                  ...links,
                  { actor, relation: "", shared: "", impression: "", contact: false, evidence: "" },
                ],
              });
          }}
        >
          <option value="">＋ 补充关系</option>
          {free.map((a) => (
            <option key={a.name}>{a.name}</option>
          ))}
        </select>
      )}
    </fieldset>
  );
}
