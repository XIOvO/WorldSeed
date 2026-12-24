import { useState } from "react";
import type { PhoneStateView } from "../../types.ts";

export interface CalendarAppProps {
  phone: PhoneStateView | null;
  busy: boolean;
  clockDate: string;
  onAddPlan: (date: string, time: string, title: string) => Promise<void>;
  onCancelPlan: (id: number) => Promise<void>;
  onDismissReminder: (id: number) => Promise<void>;
  goHome: () => void;
}

export function CalendarApp({
  phone,
  busy,
  clockDate,
  onAddPlan,
  onCancelPlan,
  onDismissReminder,
  goHome,
}: CalendarAppProps) {
  const [planOpen, setPlanOpen] = useState(false);
  const [planTime, setPlanTime] = useState("16:30");
  const [planTitle, setPlanTitle] = useState("");

  async function handleAddPlan(e: React.FormEvent) {
    e.preventDefault();
    const title = planTitle.trim();
    if (!title || busy) return;
    setPlanTitle("");
    setPlanOpen(false);
    await onAddPlan(clockDate, planTime, title);
  }

  return (
    <>
      <header className="vn-phone-header">
        <button type="button" className="vn-phone-back" onClick={goHome} aria-label="返回桌面">
          ‹
        </button>
        <div className="vn-phone-title-group">
          <span className="vn-phone-app-title">日程</span>
          {phone?.calendar && (
            <span className="vn-phone-app-sub">
              {phone.calendar.date.slice(5)} · {phone.calendar.label}
            </span>
          )}
        </div>
        <button type="button" className="vn-phone-mini-btn" onClick={() => setPlanOpen(v => !v)}>
          {planOpen ? "取消" : "+ 记事"}
        </button>
      </header>

      <div className="vn-phone-body">
        <div className="vn-phone-calendar">
          {phone?.reminders.map(r => (
            <div key={r.id}>
              <strong>
                {r.date} {r.time} · {r.title}
              </strong>
              <button
                type="button"
                disabled={busy}
                className="vn-phone-mini-btn"
                onClick={() => void onDismissReminder(r.id)}
              >
                知道了
              </button>
            </div>
          ))}
          {planOpen && (
            <form className="vn-phone-plan-form" onSubmit={handleAddPlan}>
              <input
                className="vn-phone-plan-time"
                type="time"
                value={planTime}
                onChange={e => setPlanTime(e.target.value)}
                required
              />
              <input
                className="vn-phone-plan-input"
                value={planTitle}
                maxLength={60}
                placeholder="记一条约定或备忘…"
                onChange={e => setPlanTitle(e.target.value)}
                required
              />
              <button type="submit" className="vn-phone-mini-btn" disabled={busy}>
                保存
              </button>
            </form>
          )}

          <div className="vn-phone-section">今日安排</div>
          {phone?.calendar?.activities.map(act => (
            <div key={act.id} className="vn-phone-plan-item">
              <span className="vn-phone-plan-badge">{act.time}</span>
              <span className="vn-phone-plan-text">{act.title}</span>
            </div>
          ))}

          <div className="vn-phone-section">个人备忘</div>
          {phone?.calendar && phone.calendar.personal.length > 0 ? (
            phone.calendar.personal.map(item => (
              <div key={item.id} className="vn-phone-plan-item">
                <span className="vn-phone-plan-badge">{item.time}</span>
                <span className="vn-phone-plan-text">{item.title}</span>
                <button
                  type="button"
                  className="vn-phone-plan-del"
                  disabled={busy}
                  aria-label="删除日程"
                  onClick={() => void onCancelPlan(item.id)}
                >
                  ×
                </button>
              </div>
            ))
          ) : (
            <div className="vn-phone-empty is-compact">暂无个人备忘。</div>
          )}
        </div>
      </div>
    </>
  );
}
