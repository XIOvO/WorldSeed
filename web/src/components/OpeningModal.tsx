import { useEffect, useMemo, useState } from "react";
import type { OpeningDateNode, OpeningForm } from "../types.ts";
import { OpeningEmblem } from "./Icons.tsx";

interface OpeningModalProps {
  form: OpeningForm;
  dateNodes?: OpeningDateNode[];
  answers: Record<string, string>;
  preview: { location: string; date?: string; time?: string } | null;
  brandLogoUrl: string | null;
  dateLabel: string;
  error: string | null;
  busy: boolean;
  onChangeAnswer: (fieldId: string, value: string) => void;
  onOffline: () => void;
  onReuse?: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onBackToTitle?: () => void;
}

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

function parseYm(iso: string): { year: number; month: number } {
  const parts = iso.split("-").map(Number);
  if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return { year: parts[0], month: parts[1] };
  }
  return { year: 2016, month: 5 };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function buildMonthCells(year: number, month: number): (string | null)[] {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: (string | null)[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${year}-${pad2(month)}-${pad2(d)}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function formatCnDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${y}年${m}月${d}日 · 周${WEEKDAYS[dow]}`;
}

export function OpeningModal({
  form,
  dateNodes = [],
  answers,
  brandLogoUrl,
  error,
  busy,
  onChangeAnswer,
  onOffline, onReuse, onSubmit,
  onBackToTitle,
}: OpeningModalProps) {
  const [logoFailed, setLogoFailed] = useState(false);

  const selectedDate = answers["start-date"] || "2016-05-16";
  const initialYm = parseYm(selectedDate);
  const [viewYear, setViewYear] = useState(initialYm.year);
  const [viewMonth, setViewMonth] = useState(initialYm.month);
  useEffect(()=>{
    const next=parseYm(selectedDate);
    setViewYear(next.year);
    setViewMonth(next.month);
  },[selectedDate]);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const nodeByDate = useMemo(() => new Map(dateNodes.map(n => [n.date, n])), [dateNodes]);
  const monthPreferredYear = useMemo(() => {
    const map = new Map<number, number[]>();
    for (const n of dateNodes) {
      const { year, month } = parseYm(n.date);
      const list = map.get(month) ?? [];
      if (!list.includes(year)) list.push(year);
      map.set(month, list);
    }
    return map;
  }, [dateNodes]);
  const quickMonths = useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => {
        const month = idx + 1;
        const years = monthPreferredYear.get(month) ?? [];
        return { month, label: `${month}月`, hasStory: years.length > 0 };
      }),
    [monthPreferredYear],
  );

  const cells = useMemo(() => buildMonthCells(viewYear, viewMonth), [viewYear, viewMonth]);
  const inspectDate = hoveredDate ?? selectedDate;
  const inspectNode = nodeByDate.get(inspectDate) ?? null;

  const byId = useMemo(() => new Map(form.fields.map(f => [f.id, f])), [form.fields]);
  const familyName = answers["family-name"] ?? "";
  const givenName = answers["given-name"] ?? "";
  const fullName = `${familyName.trim()}${givenName.trim()}`;
  const appearance = answers.appearance ?? "";
  const personality = answers.personality ?? "";
  const background = answers.background ?? "";
  const pastExperience = answers["past-experience"] ?? "";

  const canSubmit = !busy && Boolean(familyName.trim()) && Boolean(givenName.trim());

  function stepMonth(delta: number) {
    let m = viewMonth + delta;
    let y = viewYear;
    while (m < 1) {
      m += 12;
      y -= 1;
    }
    while (m > 12) {
      m -= 12;
      y += 1;
    }
    setViewYear(y);
    setViewMonth(m);
  }

  return (
    <div className="vn-modal-backdrop">
      <form className="vn-open-card vn-open-oregairu vn-paper-tex" onSubmit={onSubmit}>
        {/* LEFT COLUMN: INTERACTIVE MONTHLY CALENDAR & HOVER STORY PREVIEW */}
        <div className="vn-open-aside vn-open-cal-col">
          {onBackToTitle && (
            <button
              type="button"
              className="vn-open-back-btn"
              disabled={busy}
              onClick={onBackToTitle}
            >
              ‹ 返回主标题
            </button>
          )}
          <div className="vn-open-brand-compact">
            {brandLogoUrl && !logoFailed ? (
              <img
                className="vn-open-logo-sm"
                src={brandLogoUrl}
                alt="我的青春恋爱物语果然有问题。"
                draggable={false}
                onError={() => setLogoFailed(true)}
              />
            ) : (
              <OpeningEmblem />
            )}
            <div>
              <div className="vn-open-chapter">起始日期</div>
              <h1 className="vn-open-title-sm">选择故事开始的那一天</h1>
            </div>
          </div>

          {/* Calendar Widget */}
          <div className="vn-cal-box">
            <div className="vn-cal-header">
              <button type="button" className="vn-cal-nav" onClick={() => stepMonth(-1)} aria-label="上个月">
                ‹
              </button>
              <div className="vn-cal-ym-group">
                <select
                  className="vn-cal-year-select"
                  aria-label="选择年份"
                  value={viewYear}
                  onChange={e => setViewYear(Number(e.target.value))}
                >
                  {Array.from({ length: 17 }, (_, i) => 2010 + i).map(y => (
                    <option key={y} value={y}>
                      {y} 年
                    </option>
                  ))}
                </select>
                <span className="vn-cal-ym">{viewMonth} 月</span>
              </div>
              <button type="button" className="vn-cal-nav" onClick={() => stepMonth(1)} aria-label="下个月">
                ›
              </button>
            </div>

            <div className="vn-cal-quick-months">
              {quickMonths.map(qm => {
                const isCurrent = qm.month === viewMonth;
                return (
                  <button
                    key={qm.month}
                    type="button"
                    className={`vn-cal-month-pill ${isCurrent ? "is-active" : ""}`}
                    onClick={() => setViewMonth(qm.month)}
                  >
                    {qm.label}
                  </button>
                );
              })}
            </div>

            <div className="vn-cal-weekdays">
              {WEEKDAYS.map((w, idx) => (
                <span key={w} className={idx === 0 || idx === 6 ? "is-weekend" : ""}>
                  {w}
                </span>
              ))}
            </div>

            <div className="vn-cal-grid" onMouseLeave={() => setHoveredDate(null)}>
              {cells.map((iso, idx) => {
                if (!iso) return <span key={`empty-${idx}`} className="vn-cal-empty" />;
                const dayNum = Number(iso.slice(8, 10));
                const isSelected = iso === selectedDate;
                const hasStory = nodeByDate.has(iso);
                const dow = idx % 7;
                return (
                  <button
                    key={iso}
                    type="button"
                    className={[
                      "vn-cal-day",
                      isSelected ? "is-selected" : "",
                      hasStory ? "has-story" : "",
                      dow === 0 || dow === 6 ? "is-weekend" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onMouseEnter={() => setHoveredDate(iso)}
                    onFocus={() => setHoveredDate(iso)}
                    onClick={() => onChangeAnswer("start-date", iso)}
                  >
                    <span>{dayNum}</span>
                    {hasStory && <span className="vn-cal-story-dot" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>

            <div className="vn-cal-legend">
              <span className="vn-cal-legend-item">
                <span className="vn-cal-story-dot" /> 含剧情节点（悬停可预览）
              </span>
            </div>
          </div>

          {/* Hover / Selected Date Story Card */}
          <div className={`vn-open-story-box ${hoveredDate ? "is-hovering" : ""}`}>
            <div className="vn-open-story-head">
              <div className="vn-open-story-meta">
                <span className="vn-open-story-era">
                  {hoveredDate ? "悬停预览" : "已选日期"} · {formatCnDate(inspectDate)}
                </span>
                {inspectNode && <span className="vn-open-story-tag">{inspectNode.era}</span>}
              </div>
              <strong>{inspectNode ? inspectNode.title : "平凡的一天 · 自由日常"}</strong>
            </div>
            {inspectNode ? (
              <>
                <p className="vn-open-story-summary">{inspectNode.summary}</p>
                {inspectNode.storyHints.length > 0 && (
                  <ul className="vn-open-story-hints">
                    {inspectNode.storyHints.map((h, i) => (
                      <li key={i}>{h}</li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <p className="vn-open-story-summary">
                这一天暂无特定剧情标注，你可以从自由日常开始；若后续接入该日剧情节点，将自动在此显示。
              </p>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: UNRESTRICTED CHARACTER SHEET */}
        <div className="vn-open-body vn-open-sheet-col">
          <div className="vn-open-sheet-scroll">
            <div className="vn-open-sheet-head">
              <h2>人物档案</h2>
              {onReuse && <button type="button" className="vn-models-mini-btn" disabled={busy} onClick={onReuse}>沿用上一存档的原始设定</button>}
              <p>不设固定身份限制——无论是学生、老师、学长还是校外访客，均由你自由书写。</p>
            </div>

            {error && <div className="vn-error" role="alert">
              {error === "opening_answers_invalid"
                ? "请检查姓、名是否已填写，档案是否超长或含有制表符等特殊字符。外貌、性格、背景和过往经历可以换行。"
                : error}
            </div>}

            {/* Name: Family + Given */}
            <div className="vn-open-name-grid">
              <div className="vn-field">
                <label htmlFor="ws-family-name">
                  姓 <span className="vn-req">*</span>
                </label>
                <input
                  id="ws-family-name"
                  className="vn-field-input"
                  value={familyName}
                  maxLength={byId.get("family-name")?.kind === "text" ? (byId.get("family-name") as { maxLength: number }).maxLength : 12}
                  required
                  placeholder="请输入姓氏"
                  onChange={e => onChangeAnswer("family-name", e.target.value)}
                />
              </div>
              <div className="vn-field">
                <label htmlFor="ws-given-name">
                  名 <span className="vn-req">*</span>
                </label>
                <input
                  id="ws-given-name"
                  className="vn-field-input"
                  value={givenName}
                  maxLength={byId.get("given-name")?.kind === "text" ? (byId.get("given-name") as { maxLength: number }).maxLength : 12}
                  required
                  placeholder="请输入名字"
                  onChange={e => onChangeAnswer("given-name", e.target.value)}
                />
              </div>
            </div>

            {/* Appearance */}
            <div className="vn-field">
              <div className="vn-field-label-row">
                <label htmlFor="ws-appearance">外貌（选填）</label>
                <span className="vn-open-char-count">{appearance.length} / 200</span>
              </div>
              <textarea
                id="ws-appearance"
                className="vn-field-input vn-open-textarea-sm"
                rows={2}
                maxLength={200}
                value={appearance}
                placeholder="描述发色、神态、衣着风格或给人的第一印象……"
                onChange={e => onChangeAnswer("appearance", e.target.value)}
              />
            </div>

            {/* Personality */}
            <div className="vn-field">
              <div className="vn-field-label-row">
                <label htmlFor="ws-personality">性格（选填）</label>
                <span className="vn-open-char-count">{personality.length} / 200</span>
              </div>
              <textarea
                id="ws-personality"
                className="vn-field-input vn-open-textarea-sm"
                rows={2}
                maxLength={200}
                value={personality}
                placeholder="描述待人接物的方式、处事习惯、说话风格或内心倾向……"
                onChange={e => onChangeAnswer("personality", e.target.value)}
              />
            </div>

            {/* Background */}
            <div className="vn-field">
              <div className="vn-field-label-row">
                <label htmlFor="ws-background">背景（身份 / 住址 / 家庭等，选填）</label>
                <span className="vn-open-char-count">{background.length} / 260</span>
              </div>
              <textarea
                id="ws-background"
                className="vn-field-input vn-open-textarea-sm"
                rows={2}
                maxLength={260}
                value={background}
                placeholder="描述你的身份或职业（学生、教师、毕业生等）、日常住处、家庭情况或活动范围……"
                onChange={e => onChangeAnswer("background", e.target.value)}
              />
            </div>

            {/* Past Experience */}
            <div className="vn-field">
              <div className="vn-field-label-row">
                <label htmlFor="ws-past-experience">过往经历（选填）</label>
                <span className="vn-open-char-count">{pastExperience.length} / 4000</span>
              </div>
              <textarea
                id="ws-past-experience"
                className="vn-field-input vn-open-textarea"
                rows={3}
                maxLength={4000}
                value={pastExperience}
                placeholder="描述来到这里之前的重要经历、影响过你的往事，或你想补充的其他设定……"
                onChange={e => onChangeAnswer("past-experience", e.target.value)}
              />
            </div>
            {byId.has("extra-settings") && <div className="vn-field">
              <div className="vn-field-label-row">
                <label htmlFor="ws-extra-settings">额外设定（选填）</label>
                <span className="vn-open-char-count">{(answers["extra-settings"]??"").length} / 4000</span>
              </div>
              <textarea id="ws-extra-settings" className="vn-field-input vn-open-textarea" rows={5}
                maxLength={4000} value={answers["extra-settings"]??""}
                onChange={e=>onChangeAnswer("extra-settings",e.target.value)}
                placeholder="人物补充、世界变化、希望怎样开局，都可以一起写。例如：我和同桌从小认识，只有我们知道。希望从校庆筹备的第一天开始。"/>
              <small>GM 会整理为本存档的事实与期望，确认前可以修改知情范围。</small>
            </div>}
          </div>

          {/* Sticky Bottom Action Bar */}
          <div className="vn-open-sheet-footer" style={{flexWrap:"wrap"}}>
            <div className="vn-open-footer-summary">
              <span>{selectedDate}</span>
              <span className="vn-open-footer-sep">·</span>
              <strong>{fullName || "请填写姓与名"}</strong>
            </div>
            <button type="button" className="vn-models-mini-btn" disabled={!canSubmit} onClick={onOffline}>离线整理</button>
            <button type="submit" className="vn-open-submit vn-open-submit-inline" disabled={!canSubmit}>
              {busy ? "正在整理…" : "生成开局档案"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
