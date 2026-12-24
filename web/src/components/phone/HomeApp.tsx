import type { PhoneStateView } from "../../types.ts";

export type PhoneApp = "home" | "line" | "calendar" | "music" | "album" | "notes" | "maps";

export interface HomeAppProps {
  clockTime: string;
  shortDate: string;
  dayNum: string;
  phone: PhoneStateView | null;
  onOpenApp: (app: PhoneApp, openChats?: boolean) => void;
}

export function HomeApp({ clockTime, shortDate, dayNum, phone, onOpenApp }: HomeAppProps) {
  return (
    <div className="vn-phone-home">
      <div className="vn-phone-home-widget">
        <div className="vn-phone-home-time">{clockTime || "15:30"}</div>
        <div className="vn-phone-home-date">
          {shortDate} · {phone?.calendar?.label ?? "上课日"}
        </div>
      </div>

      <div className="vn-phone-app-grid">
        <button type="button" className="vn-app-tile" onClick={() => onOpenApp("line", true)}>
          <span className="vn-app-icon is-line">
            <svg width="34" height="34" viewBox="0 0 36 36" fill="none" aria-hidden="true">
              <path
                d="M18 6.5C10.8 6.5 5 11.3 5 17.2c0 3.3 1.8 6.2 4.6 8.2l-1.1 4.4 4.8-2.5c1.5.4 3.1.6 4.7.6 7.2 0 13-4.8 13-10.7S25.2 6.5 18 6.5Z"
                fill="#ffffff"
              />
              <text
                x="18"
                y="19.6"
                textAnchor="middle"
                fontSize="7.4"
                fontWeight="800"
                letterSpacing="0.4"
                fill="#00b900"
                fontFamily="sans-serif"
              >
                LINE
              </text>
            </svg>
            {phone && phone.unreadTotal > 0 && <span className="vn-app-badge">{phone.unreadTotal}</span>}
          </span>
          <span className="vn-app-label">LINE</span>
        </button>

        <button type="button" className="vn-app-tile" onClick={() => onOpenApp("calendar")}>
          <span className="vn-app-icon is-calendar">
            <span className="vn-cal-icon-top" />
            <span className="vn-cal-icon-day">{dayNum}</span>
          </span>
          <span className="vn-app-label">日程</span>
        </button>

        <button type="button" className="vn-app-tile" onClick={() => onOpenApp("music")}>
          <span className="vn-app-icon is-music">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 18V5l11-2v13" />
              <circle cx="6.5" cy="18" r="2.5" />
              <circle cx="17.5" cy="16" r="2.5" />
            </svg>
          </span>
          <span className="vn-app-label">音乐</span>
        </button>

        <button type="button" className="vn-app-tile" onClick={() => onOpenApp("album")}>
          <span className="vn-app-icon is-wallpaper">
            <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <circle cx="8.5" cy="9.5" r="1.6" />
              <path d="M21 15.5l-4.8-4.8L8.5 18.5" />
            </svg>
          </span>
          <span className="vn-app-label">相册</span>
        </button>

        <button type="button" className="vn-app-tile" onClick={() => onOpenApp("notes")}>
          <span className="vn-app-icon is-notes">
            <span className="vn-notes-icon-top" />
            <span className="vn-notes-icon-lines">
              <span />
              <span />
              <span />
            </span>
          </span>
          <span className="vn-app-label">备忘录</span>
        </button>

        <button type="button" className="vn-app-tile" onClick={() => onOpenApp("maps")}>
          <span className="vn-app-icon is-maps">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10Z" />
              <circle cx="12" cy="11" r="2.2" />
            </svg>
          </span>
          <span className="vn-app-label">地图</span>
        </button>
      </div>

      <div className="vn-phone-home-bottom">
        {phone?.calendar?.activities[0] && (
          <button type="button" className="vn-phone-home-card" onClick={() => onOpenApp("calendar")}>
            <span className="vn-home-card-time">{phone.calendar.activities[0].time}</span>
            <span className="vn-home-card-text">{phone.calendar.activities[0].title}</span>
          </button>
        )}

        <div className="vn-phone-home-dock">
          <button type="button" className="vn-dock-mini is-line" onClick={() => onOpenApp("line", true)} aria-label="LINE">
            LINE
          </button>
          <button type="button" className="vn-dock-mini is-music" onClick={() => onOpenApp("music")} aria-label="音乐">
            ♪
          </button>
          <button type="button" className="vn-dock-mini is-wallpaper" onClick={() => onOpenApp("album")} aria-label="相册">
            ▣
          </button>
          <button type="button" className="vn-dock-mini is-notes" onClick={() => onOpenApp("notes")} aria-label="备忘录">
            ✎
          </button>
        </div>
      </div>
    </div>
  );
}
