import { useEffect, useRef, useState } from "react";
import { formatMessagePreview, parseStickerToken } from "../../phone/messages.ts";
import type { ActorBond, PhoneStateView, SocialAction } from "../../types.ts";
import { ACTOR_STATUS, STICKERS, schoolName, shortSchoolName, type StickerDef } from "../../worlds/current.ts";
import { Avatar } from "../Avatar.tsx";
import { StickerLibrary, requestStickers, type Library } from "../StickerLibrary.tsx";
import { Timeline } from "../Timeline.tsx";

export type LineTab = "friends" | "chats" | "timeline";
type PickerTab = "emoji" | "sticker";

const EMOJIS = [
  "😊", "😄", "😆", "😳", "🥺", "😅", "😌", "🤔",
  "😮", "😢", "😤", "🙏", "✨", "🌸", "☕", "🍰",
  "📚", "🐾", "🎵", "☁️", "🌙", "💌", "👍", "💕",
];

function formatLineDatePill(dateStr: string): string {
  if (!dateStr) return "5月16日(月)";
  const d = new Date(`${dateStr}T00:00:00`);
  const days = ["日", "月", "火", "水", "木", "金", "土"];
  if (Number.isNaN(d.getTime())) return dateStr;
  return `${d.getMonth() + 1}月${d.getDate()}日(${days[d.getDay()]})`;
}

function StickerCard({ sticker }: { sticker: StickerDef }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="vn-sticker-card">
      {!failed ? (
        <img
          className={sticker.id.startsWith("usr_") ? "vn-sticker-img ws-custom" : "vn-sticker-img"}
          src={sticker.src}
          alt={sticker.label}
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="vn-sticker-fallback">{sticker.label}</span>
      )}
      <span className="vn-sticker-caption" lang="ja">{sticker.caption}</span>
    </div>
  );
}

export interface LineAppProps {
  phone: PhoneStateView | null;
  bonds?: ActorBond[];
  playerName: string;
  clockDate: string;
  busy: boolean;
  lineTab: LineTab;
  setLineTab: (tab: LineTab) => void;
  activeThreadId: number | null;
  setActiveThreadId: (id: number | null) => void;
  goHome: () => void;
  onAddContact: (actor: string) => Promise<void>;
  onCreateGroup: (title: string, members: string[]) => Promise<void>;
  onSocial: (action: SocialAction) => Promise<boolean>;
  onSendMessage: (threadId: number, text: string) => Promise<void>;
  onReadThread: (threadId: number) => Promise<void>;
}

export function LineApp({
  phone,
  bonds,
  playerName,
  clockDate,
  busy,
  lineTab,
  setLineTab,
  activeThreadId,
  setActiveThreadId,
  goHome,
  onAddContact,
  onCreateGroup,
  onSocial,
  onSendMessage,
  onReadThread,
}: LineAppProps) {
  const [draft, setDraft] = useState("");
  const [library, setLibrary] = useState<Library | null>(null);
  const [pickerTab, setPickerTab] = useState<PickerTab | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const social = Array.isArray(phone?.timeline);
  useEffect(() => {
    if (!social) return;
    let mounted = true;
    void requestStickers("list")
      .then(data => {
        if (mounted) setLibrary(data);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [social]);

  const activeThread = phone?.inbox.find(c => c.id === activeThreadId) ?? null;
  const messages = activeThread ? (phone?.histories[activeThread.id] ?? []) : [];

  useEffect(() => {
    if (!busy && activeThread && activeThread.unread > 0) {
      void onReadThread(activeThread.id);
    }
  }, [busy, activeThread, onReadThread]);

  useEffect(() => {
    if (!activeThreadId) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, activeThreadId, pickerTab]);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || !activeThread || busy) return;
    setDraft("");
    setPickerTab(null);
    await onSendMessage(activeThread.id, text);
  }

  async function handleSendSticker(stickerId: string) {
    if (!activeThread || busy) return;
    setPickerTab(null);
    await onSendMessage(activeThread.id, `[sticker:${stickerId}]`);
  }

  const groupThreads = phone?.inbox.filter(c => c.members.length > 1) ?? [];
  const canCreateClubGroup = Boolean(phone && phone.contacts.length >= 2 && groupThreads.length === 0);

  return (
    <>
      <header className="vn-phone-header is-line-navy">
        {activeThread ? (
          <>
            <button
              type="button"
              className="vn-phone-back is-navy-btn"
              onClick={() => {
                setPickerTab(null);
                setActiveThreadId(null);
              }}
              aria-label="返回聊天列表"
            >
              ‹
            </button>
            <div className="vn-phone-title-group">
              <span className="vn-phone-app-title">{activeThread.title}</span>
              {activeThread.members.length > 1 && (
                <span className="vn-phone-app-sub">({activeThread.members.length})</span>
              )}
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              className="vn-phone-back is-navy-btn"
              onClick={() => {
                setPickerTab(null);
                goHome();
              }}
              aria-label="返回桌面"
            >
              ‹
            </button>
            <div className="vn-phone-title-group">
              <span className="vn-phone-app-title" lang="ja">
                {lineTab === "friends"
                  ? `友だち (${phone?.contacts.length ?? 0})`
                  : lineTab === "chats"
                    ? `トーク (${phone?.inbox.length ?? 0})`
                    : "タイムライン"}
              </span>
            </div>
            {canCreateClubGroup && phone && (
              <button
                type="button"
                className="vn-line-navy-action"
                disabled={busy}
                onClick={() => void onCreateGroup("侍奉部", phone.contacts.map(c => c.actor))}
              >
                + 建群
              </button>
            )}
          </>
        )}
      </header>

      <div className={`vn-phone-body ${activeThread ? "is-line2016-canvas" : "is-line2016-list"}`} ref={scrollRef}>
        {!phone || phone.locked ? (
          <div className="vn-phone-empty">进入故事后即可使用 LINE。</div>
        ) : activeThread ? (
          <div className="vn-phone-messages">
            <div className="vn-line-date-pill" lang="ja">
              {formatLineDatePill(clockDate)}
            </div>
            {messages.length === 0 ? (
              <div className="vn-line-empty-hint">还没有消息，发一句问候或贴图吧。</div>
            ) : (
              messages.map(m => {
                const mine = m.actor === null;
                const sticker = parseStickerToken(m.text, m.stickerLabel);
                return (
                  <div key={m.id} className={`vn-msg-row ${mine ? "is-mine" : "is-other"}`}>
                    {!mine && <Avatar name={m.actor ?? ""} />}
                    <div className="vn-msg-col">
                      {!mine && activeThread.members.length > 1 && <span className="vn-msg-sender">{m.actor}</span>}
                      <div className="vn-msg-line">
                        {mine && (
                          <span className="vn-msg-meta is-on-canvas">
                            <span className="vn-msg-read" lang="ja">既読</span>
                            <span>{m.time.slice(0, 5)}</span>
                          </span>
                        )}
                        {sticker ? <StickerCard sticker={sticker} /> : <div className="vn-msg-bubble is-tailed">{m.text}</div>}
                        {!mine && <span className="vn-msg-meta is-on-canvas">{m.time.slice(0, 5)}</span>}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : lineTab === "friends" ? (
          <div className="vn-line-friends">
            <div className="vn-line-group-head">プロフィール</div>
            <div className="vn-phone-row is-static">
              <Avatar name={playerName || "我"} isGroup />
              <div className="vn-phone-row-main">
                <div className="vn-phone-row-name">{playerName || "我"}</div>
                <div className="vn-phone-row-sub">{schoolName}</div>
              </div>
            </div>

            <div className="vn-line-group-head">
              <span>グループ ({groupThreads.length})</span>
              {canCreateClubGroup && phone && (
                <button
                  type="button"
                  className="vn-line-group-btn"
                  disabled={busy}
                  onClick={() => void onCreateGroup("侍奉部", phone.contacts.map(c => c.actor))}
                >
                  + 侍奉部
                </button>
              )}
            </div>
            {groupThreads.map(g => (
              <button
                key={g.id}
                type="button"
                className="vn-phone-row"
                onClick={() => {
                  setLineTab("chats");
                  setActiveThreadId(g.id);
                }}
              >
                <Avatar name={g.title} isGroup />
                <div className="vn-phone-row-main">
                  <div className="vn-phone-row-name">
                    {g.title} ({g.members.length})
                  </div>
                </div>
              </button>
            ))}

            <div className="vn-line-group-head">友だち ({phone.contacts.length})</div>
            {phone.contacts.map(c => {
              const bond = bonds?.find(b => b.actor === c.actor);
              return (
                <button
                  key={c.actor}
                  type="button"
                  className="vn-phone-row"
                  onClick={() => {
                    setLineTab("chats");
                    setActiveThreadId(c.thread);
                  }}
                >
                  <Avatar name={c.name} />
                  <div className="vn-phone-row-main">
                    <div className="vn-phone-row-name">
                      <span>{c.name}</span>
                      {bond && (
                        <span
                          style={{
                            marginLeft: 6,
                            fontSize: "0.72rem",
                            padding: "1px 6px",
                            borderRadius: 99,
                            background: "rgba(92,138,184,0.14)",
                            color: "#3b6590",
                            fontWeight: 500,
                          }}
                        >
                          {bond.stageLabel}
                        </span>
                      )}
                    </div>
                    <div className="vn-phone-row-sub">
                      {bond ? `${bond.impression} · 称呼：${bond.addressAs}` : (ACTOR_STATUS[c.actor] ?? shortSchoolName)}
                    </div>
                  </div>
                </button>
              );
            })}

            {phone.availableActors.length > 0 && (
              <>
                <div className="vn-line-group-head">知り合いかも？</div>
                {phone.availableActors.map(actor => (
                  <div key={actor} className="vn-phone-row is-static">
                    <Avatar name={actor} />
                    <div className="vn-phone-row-main">
                      <div className="vn-phone-row-name">{actor}</div>
                      <div className="vn-phone-row-sub">{ACTOR_STATUS[actor] ?? shortSchoolName}</div>
                    </div>
                    <button
                      type="button"
                      className="vn-phone-mini-btn"
                      disabled={busy}
                      onClick={() => void onAddContact(actor)}
                    >
                      + 追加
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>
        ) : lineTab === "chats" ? (
          <div className="vn-phone-list">
            {phone.inbox.length === 0 ? (
              <div className="vn-phone-empty">
                还没有聊天记录。<br />点下方「友だち」开始聊天吧。
              </div>
            ) : (
              phone.inbox.map(conv => (
                <button key={conv.id} type="button" className="vn-phone-row" onClick={() => setActiveThreadId(conv.id)}>
                  <Avatar name={conv.title} isGroup={conv.members.length > 1} />
                  <div className="vn-phone-row-main">
                    <div className="vn-phone-row-top">
                      <span className="vn-phone-row-name">
                        {conv.title}
                        {conv.members.length > 1 ? ` (${conv.members.length})` : ""}
                      </span>
                      {conv.latest && <span className="vn-phone-row-time">{conv.latest.time.slice(0, 5)}</span>}
                    </div>
                    <div className="vn-phone-row-sub">
                      {conv.latest
                        ? `${conv.latest.actor ? "" : "我："}${formatMessagePreview(conv.latest.text, conv.latest.stickerLabel)}`
                        : "点击开始聊天"}
                    </div>
                  </div>
                  {conv.unread > 0 && <span className="vn-line-unread">{conv.unread}</span>}
                </button>
              ))
            )}
          </div>
        ) : (
          <Timeline phone={phone} busy={busy} playerName={playerName} send={onSocial} />
        )}
      </div>

      {activeThread && pickerTab && (
        <div className="vn-line-picker">
          <div className="vn-line-picker-tabs">
            <button
              type="button"
              className={`vn-line-ptab ${pickerTab === "sticker" ? "is-active" : ""}`}
              onClick={() => {
                setPickerTab("sticker");
                if (social && !library) {
                  void requestStickers("list").then(setLibrary).catch(() => setLibrary(null));
                }
              }}
            >
              表情包
            </button>
            <button
              type="button"
              className={`vn-line-ptab ${pickerTab === "emoji" ? "is-active" : ""}`}
              onClick={() => setPickerTab("emoji")}
            >
              Emoji
            </button>
          </div>

          {pickerTab === "emoji" ? (
            <div className="vn-emoji-grid">
              {EMOJIS.map(em => (
                <button key={em} type="button" className="vn-emoji-btn" onClick={() => setDraft(prev => prev + em)}>
                  {em}
                </button>
              ))}
            </div>
          ) : (
            <div className="vn-sticker-unified">
              <div className="vn-sticker-grid">
                {STICKERS.map(st => (
                  <button
                    key={st.id}
                    type="button"
                    className="vn-sticker-btn"
                    disabled={busy}
                    onClick={() => void handleSendSticker(st.id)}
                  >
                    <img src={st.src} alt={st.label} />
                    <span>{st.label}</span>
                  </button>
                ))}
              </div>
              {social && (
                <div className="vn-sticker-custom-section">
                  {library ? (
                    <StickerLibrary library={library} update={setLibrary} busy={busy} send={id => void handleSendSticker(id)} />
                  ) : (
                    <button
                      type="button"
                      className="vn-sticker-reload"
                      onClick={() => void requestStickers("list").then(setLibrary).catch(() => setLibrary(null))}
                    >
                      加载自定义表情包…
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {activeThread ? (
        <form className="vn-phone-composer" onSubmit={handleSend}>
          <button
            type="button"
            className={`vn-phone-emoji-toggle ${pickerTab ? "is-active" : ""}`}
            onClick={() => {
              setPickerTab(prev => {
                const next = prev ? null : "sticker";
                if (next === "sticker" && social && !library) {
                  void requestStickers("list").then(setLibrary).catch(() => setLibrary(null));
                }
                return next;
              });
            }}
            aria-label="表情与贴图"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9.5" />
              <circle cx="9" cy="10" r="0.9" fill="currentColor" stroke="none" />
              <circle cx="15" cy="10" r="0.9" fill="currentColor" stroke="none" />
              <path d="M8.5 14.5c.9 1.3 2.1 2 3.5 2s2.6-.7 3.5-2" />
            </svg>
          </button>
          <input
            className="vn-phone-input"
            value={draft}
            maxLength={400}
            placeholder="メッセージを入力…"
            disabled={busy}
            onChange={e => setDraft(e.target.value)}
          />
          <button type="submit" className="vn-phone-send is-line-send" disabled={busy || !draft.trim()} aria-label="发送">
            ↑
          </button>
        </form>
      ) : (
        <nav className="vn-phone-tabs is-line-tabs" aria-label="LINE 底部导航">
          <button type="button" className={`vn-phone-tab ${lineTab === "friends" ? "is-active" : ""}`} onClick={() => setLineTab("friends")}>
            <span lang="ja">友だち</span>
          </button>
          <button type="button" className={`vn-phone-tab ${lineTab === "chats" ? "is-active" : ""}`} onClick={() => setLineTab("chats")}>
            <span lang="ja">トーク</span>
            {phone && phone.unreadTotal > 0 && <span className="vn-phone-tab-dot" />}
          </button>
          <button type="button" className={`vn-phone-tab ${lineTab === "timeline" ? "is-active" : ""}`} onClick={() => setLineTab("timeline")}>
            <span lang="ja">タイムライン</span>
          </button>
        </nav>
      )}
    </>
  );
}
