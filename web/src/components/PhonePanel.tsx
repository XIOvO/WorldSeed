import { lazy, Suspense, useEffect, useState } from "react";
import type { ActorBond, InventoryView, PhoneStateView, SocialAction } from "../types.ts";
import { IconClose } from "./Icons.tsx";
import type { ItemHandler } from "./ItemActions.tsx";
import { Album } from "./phone/Album.tsx";
import { CalendarApp } from "./phone/CalendarApp.tsx";
import { HomeApp, type PhoneApp } from "./phone/HomeApp.tsx";
import { LineApp, type LineTab } from "./phone/LineApp.tsx";
import { Music } from "./phone/Music.tsx";
import { NotesApp } from "./phone/NotesApp.tsx";

export { formatMessagePreview } from "../phone/messages.ts";

const PhoneMapsApp = lazy(async () => ({ default: (await import("./PhoneMapsApp.tsx")).PhoneMapsApp }));

interface PhonePanelProps {
  phone: PhoneStateView | null;
  bonds?: ActorBond[];
  inventory?: InventoryView | null;
  actors: string[];
  actionError: string | null;
  onItem: ItemHandler;
  onDismissReminder: (id: number) => Promise<void>;
  playerName: string;
  clockTime: string;
  clockDate: string;
  currentPlace?: string;
  exits?: string[];
  onMove?: (destination: string) => Promise<void>;
  initialThreadId?: number | null;
  illustrations: string[];
  bgmList: { id: string; url: string }[];
  bgmMuted: boolean;
  bgmTrackUrl: string | null;
  busy: boolean;
  onClose: () => void;
  onToggleBgm: () => void;
  onSelectBgmTrack: (url: string) => void;
  onAddContact: (actor: string) => Promise<void>;
  onCreateGroup: (title: string, members: string[]) => Promise<void>;
  onSocial: (action: SocialAction) => Promise<boolean>;
  onSendMessage: (threadId: number, text: string) => Promise<void>;
  onReadThread: (threadId: number) => Promise<void>;
  onAddPlan: (date: string, time: string, title: string) => Promise<void>;
  onCancelPlan: (id: number) => Promise<void>;
}

const WALLPAPER_KEY = "ws.phoneWallpaper";
const NOTES_KEY = "ws.phoneNotes";

function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLS(key: string, value: string | null) {
  try {
    if (value !== null) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // ignore quota errors
  }
}

export function PhonePanel({
  phone,
  bonds,
  inventory = null,
  actors,
  actionError,
  onItem,
  onDismissReminder,
  playerName,
  clockTime,
  clockDate,
  currentPlace = "侍奉部部室",
  exits = [],
  onMove,
  initialThreadId = null,
  illustrations,
  bgmList,
  bgmMuted,
  bgmTrackUrl,
  busy,
  onClose,
  onToggleBgm,
  onSelectBgmTrack,
  onAddContact,
  onCreateGroup,
  onSocial,
  onSendMessage,
  onReadThread,
  onAddPlan,
  onCancelPlan,
}: PhonePanelProps) {
  const [app, setApp] = useState<PhoneApp>(initialThreadId !== null ? "line" : "home");
  const [lineTab, setLineTab] = useState<LineTab>("chats");
  const [activeThreadId, setActiveThreadId] = useState<number | null>(initialThreadId);
  const [wallpaper, setWallpaper] = useState<string | null>(() => readLS(WALLPAPER_KEY));
  const [notesText, setNotesText] = useState<string>(
    () => readLS(NOTES_KEY) ?? "・侍奉部放学后活动室在特别栋。\n・雪之下喜欢红茶和潘先生。",
  );

  useEffect(() => {
    if (initialThreadId !== null) {
      setApp("line");
      setLineTab("chats");
      setActiveThreadId(initialThreadId);
    }
  }, [initialThreadId]);

  function applyWallpaper(url: string | null) {
    setWallpaper(url);
    writeLS(WALLPAPER_KEY, url);
  }

  function goHome() {
    setActiveThreadId(null);
    setApp("home");
  }

  const dayNum = clockDate ? clockDate.slice(8, 10).replace(/^0/, "") : "16";
  const shortDate = clockDate ? clockDate.slice(5).replace("-", "月") + "日" : "5月16日";

  return (
    <div className="vn-phone-dock" role="dialog" aria-label="手机">
      <div className={`vn-phone-shell ${app === "home" ? "is-home" : ""} ${app === "line" ? "is-line-app" : ""}`}>
        {app === "home" && wallpaper && (
          <div className="vn-phone-wallpaper-bg" style={{ backgroundImage: `url("${wallpaper}")` }} aria-hidden="true" />
        )}
        {app === "home" && <div className="vn-phone-wallpaper-scrim" aria-hidden="true" />}

        <div className={`vn-phone-statusbar ${app === "line" ? "is-line-navy" : ""}`}>
          <span className="vn-phone-clock">{clockTime || "15:30"}</span>
          <span className="vn-phone-speaker" aria-hidden="true" />
          <div className="vn-phone-status-right">
            <span className="vn-phone-carrier">4G</span>
            <svg width="14" height="9" viewBox="0 0 18 12" fill="none" aria-hidden="true">
              <rect x="1" y="7" width="2.4" height="4" rx="0.8" fill="currentColor" opacity="0.55" />
              <rect x="5" y="5" width="2.4" height="6" rx="0.8" fill="currentColor" opacity="0.72" />
              <rect x="9" y="2.5" width="2.4" height="8.5" rx="0.8" fill="currentColor" opacity="0.9" />
              <rect x="13" y="1" width="2.4" height="10" rx="0.8" fill="currentColor" opacity="0.3" />
            </svg>
            <button className="vn-phone-close" onClick={onClose} aria-label="收起手机">
              <IconClose size={13} />
            </button>
          </div>
        </div>

        {app === "home" && (
          <HomeApp
            clockTime={clockTime}
            shortDate={shortDate}
            dayNum={dayNum}
            phone={phone}
            onOpenApp={(nextApp, openChats) => {
              setApp(nextApp);
              if (openChats) setLineTab("chats");
            }}
          />
        )}

        {app === "line" && (
          <LineApp
            phone={phone}
            bonds={bonds}
            playerName={playerName}
            clockDate={clockDate}
            busy={busy}
            lineTab={lineTab}
            setLineTab={setLineTab}
            activeThreadId={activeThreadId}
            setActiveThreadId={setActiveThreadId}
            goHome={goHome}
            onAddContact={onAddContact}
            onCreateGroup={onCreateGroup}
            onSocial={onSocial}
            onSendMessage={onSendMessage}
            onReadThread={onReadThread}
          />
        )}

        {app === "calendar" && (
          <CalendarApp
            phone={phone}
            busy={busy}
            clockDate={clockDate}
            onAddPlan={onAddPlan}
            onCancelPlan={onCancelPlan}
            onDismissReminder={onDismissReminder}
            goHome={goHome}
          />
        )}

        {app === "music" && (
          <Music
            bgmList={bgmList}
            bgmTrackUrl={bgmTrackUrl}
            bgmMuted={bgmMuted}
            onToggleBgm={onToggleBgm}
            onSelectBgmTrack={onSelectBgmTrack}
            goHome={goHome}
          />
        )}

        {app === "album" && (
          <Album illustrations={illustrations} wallpaper={wallpaper} applyWallpaper={applyWallpaper} goHome={goHome} />
        )}

        {app === "notes" && (
          <NotesApp
            notesText={notesText}
            onChangeNotes={text => {
              setNotesText(text);
              writeLS(NOTES_KEY, text);
            }}
            inventory={inventory}
            actors={actors}
            busy={busy}
            actionError={actionError}
            onItem={onItem}
            goHome={goHome}
          />
        )}

        {app === "maps" && (
          <Suspense fallback={<div className="vn-phone-empty" role="status">正在加载地图…</div>}>
            <PhoneMapsApp
              clockDate={clockDate}
              currentPlace={currentPlace}
              exits={exits}
              busy={busy}
              onBack={goHome}
              onMove={async dest => {
                if (onMove) await onMove(dest);
              }}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
