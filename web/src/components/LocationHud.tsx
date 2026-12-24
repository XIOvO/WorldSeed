import type { PlayerStateProjection } from "../types.ts";
import { IconChevronDown, IconClock, IconCompass } from "./Icons.tsx";

interface LocationHudProps {
  showHud: boolean;
  dateLabel: string;
  hhmm: string;
  state: PlayerStateProjection;
  moveOpen: boolean;
  busy: boolean;
  onToggleMove: () => void;
  onMove: (dest: string) => void;
  onWait: (seconds: number) => void;
}

export function LocationHud({
  showHud,
  dateLabel,
  hhmm,
  state,
  moveOpen,
  busy,
  onToggleMove,
  onMove,
  onWait,
}: LocationHudProps) {
  return (
    <div className={`vn-hud-left ${!showHud ? "is-hidden" : ""}`}>
      <div className="vn-status-bar vn-paper-tex">
        {dateLabel && <span className="vn-status-date">{dateLabel}</span>}
        {hhmm && <span className="vn-status-time">{hhmm}</span>}
        <span className="vn-status-sep" />
        <button
          className={`vn-loc-btn ${moveOpen ? "is-open" : ""}`}
          onClick={onToggleMove}
          aria-expanded={moveOpen}
        >
          <span>{state.location || "未知地点"}</span>
          <span className="vn-loc-chevron"><IconChevronDown /></span>
        </button>
      </div>

      {moveOpen && (
        <div className="vn-popover vn-paper-tex">
          {state.homeRoute && (
            <div className="vn-popover-note">
              {state.homeRoute.length === 1 ? "已到家" : "回家路线 · " + state.homeRoute.join(" → ")}
            </div>
          )}
          {state.exits.map(dest => (
            <button
              key={dest}
              className="vn-popover-item"
              disabled={busy}
              onClick={() => onMove(dest)}
            >
              <span className="vn-popover-item-left"><IconCompass /><span>前往{dest}</span></span>
            </button>
          ))}
          <div className="vn-popover-sep" />
          <button
            className="vn-popover-item"
            disabled={busy}
            onClick={() => onWait(1800)}
          >
            <span className="vn-popover-item-left"><IconClock /><span>稍候片刻</span></span>
            <span className="vn-popover-meta">30分</span>
          </button>
          {state.clock && (
            <button
              className="vn-popover-item"
              disabled={busy}
              onClick={() => {
                const secOfDay = state.clock!.second % 86400;
                const target = 8 * 3600;
                const waitSeconds = secOfDay < 6 * 3600 ? target - secOfDay : (86400 - secOfDay) + target;
                onWait(waitSeconds);
              }}
            >
              <span className="vn-popover-item-left">
                <IconClock />
                <span>{(state.clock.second % 86400) < 6 * 3600 ? "休息到今早" : "结束今日 · 睡到明早"}</span>
              </span>
              <span className="vn-popover-meta">08:00</span>
            </button>
          )}
          {state.today && state.today.activities.length > 0 && (
            <>
              <div className="vn-popover-sep" />
              <div className="vn-popover-section">
                <div className="vn-popover-section-title">今日日程 · {state.today.label}</div>
                {state.today.activities.map(act => (
                  <div key={act.id} className="vn-popover-note">
                    <span className="vn-popover-note-time">{act.time}</span>
                    <span>{act.title}</span>
                  </div>
                ))}
              </div>
            </>
          )}
          {state.commission && (
            <>
              <div className="vn-popover-sep" />
              <div className="vn-popover-section">
                <div className="vn-popover-section-title">当前委托</div>
                <div className="vn-popover-note"><span>{state.commission.title}</span></div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
