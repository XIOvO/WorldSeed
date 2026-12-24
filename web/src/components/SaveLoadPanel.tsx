import { useEffect, useState } from "react";
import type { SaveEntryView, SavesOverview } from "../types.ts";

interface SaveLoadPanelProps {
  saves: SavesOverview | null;
  canSaveCurrent: boolean;
  busy: boolean;
  onSaveCheckpoint: (label: string) => Promise<void>;
  onLoadCheckpoint: (number: number) => void;
  onResumeBranch: (number: number) => void;
  onDeleteSave: (number: number) => Promise<void>;
}

const LOCATION_BG_ID: Record<string, string> = {
  侍奉部部室: "bg02",
  教室: "bg03",
  走廊: "bg04",
  校门口: "bg05",
  职员室: "bg07",
  学生会室: "bg09",
  网球场: "bg10",
  比企谷家: "bg15",
  海滨幕张: "bg16",
  稻毛海岸站: "bg17",
  千叶站: "bg17",
  永旺马林皮亚: "bg19",
  千叶萨莉亚: "bg20",
  千叶港公园: "bg27",
  雪之下公寓: "bg30",
  由比滨家: "bg32",
  家庭科室: "bg36",
  天台: "bg54",
  葛西临海水族园: "bg68",
};

function thumbFor(entry: SaveEntryView): string | null {
  const loc = entry.meta?.location;
  if (!loc) return null;
  const id = LOCATION_BG_ID[loc];
  if (!id) return null;
  const variant = entry.meta?.timeOfDay === "sunset" ? "sunset" : "day";
  return `/pack/bg/${id}/${variant}.png`;
}

function formatRealTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

function formatGameStamp(entry: SaveEntryView): string {
  const m = entry.meta;
  if (!m) return "";
  const datePart = m.date ? m.date.slice(5).replace("-", "/") : "";
  const timePart = m.time ? m.time.slice(0, 5) : "";
  return [datePart, timePart].filter(Boolean).join(" ");
}

/**
 * Light-novel Save/Load panel organized by Worldline (initial opening) ->
 * Bookmarks (checkpoints) & Progress Branches in a responsive postcard subgrid.
 */
export function SaveLoadPanel({
  saves,
  canSaveCurrent,
  busy,
  onSaveCheckpoint,
  onLoadCheckpoint,
  onResumeBranch,
  onDeleteSave,
}: SaveLoadPanelProps) {
  const worldlines = saves?.worldlines ?? [];
  const [selectedSaveId, setSelectedSaveId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  const [confirmDeleteNum, setConfirmDeleteNum] = useState<number | null>(null);

  useEffect(() => {
    if (worldlines.length === 0) return;
    if (!selectedSaveId || !worldlines.some(w => w.saveId === selectedSaveId)) {
      const current = worldlines.find(w => w.isCurrent) ?? worldlines[0];
      setSelectedSaveId(current.saveId);
    }
  }, [worldlines, selectedSaveId]);

  const activeWorldline = worldlines.find(w => w.saveId === selectedSaveId) ?? worldlines[0] ?? null;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !canSaveCurrent) return;
    await onSaveCheckpoint(note.trim());
    setNote("");
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 1800);
  }

  return (
    <div className="vn-saves-pane">
      {/* Quick bookmark bar (only when inside an active post-opening story) */}
      {canSaveCurrent && (
        <form className="vn-save-quick" onSubmit={handleSave}>
          <input
            className="vn-save-input"
            value={note}
            maxLength={48}
            placeholder="为这一刻夹入一枚书签（留空则自动以日期与地点命名）…"
            disabled={busy}
            onChange={e => setNote(e.target.value)}
          />
          <button type="submit" className="vn-save-submit" disabled={busy}>
            {justSaved ? "已夹入书签" : "夹入书签"}
          </button>
        </form>
      )}

      {/* Worldline selector strip (each initial opening = one worldline) */}
      {worldlines.length > 0 && (
        <div className="vn-worldline-strip" role="tablist" aria-label="世界线">
          {worldlines.map((wl, i) => {
            const title = wl.protagonistName
              ? `${wl.protagonistName}${wl.relationLabel ? ` · ${wl.relationLabel}` : ""}`
              : `世界线 ${worldlines.length - i}`;
            const isSelected = activeWorldline?.saveId === wl.saveId;
            return (
              <button
                key={wl.saveId}
                type="button"
                role="tab"
                aria-selected={isSelected}
                className={`vn-worldline-tab ${isSelected ? "is-active" : ""}`}
                onClick={() => setSelectedSaveId(wl.saveId)}
              >
                <span className="vn-worldline-name">
                  {title}
                  {wl.isCurrent && <span className="vn-worldline-dot" aria-label="当前世界线" />}
                </span>
                <span className="vn-worldline-meta">
                  {wl.checkpointCount > 0 ? `${wl.checkpointCount} 书签 · ` : ""}
                  {wl.branchCount} 进度
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Postcard grid of branches & checkpoints within the selected worldline */}
      {!activeWorldline || activeWorldline.entries.length === 0 ? (
        <div className="vn-saves-empty">暂无可读取的存档记录。</div>
      ) : (
        <div className="vn-save-grid">
          {activeWorldline.entries.map(entry => {
            const thumb = thumbFor(entry);
            const gameStamp = formatGameStamp(entry);
            const realStamp = formatRealTime(entry.meta?.updatedAt ?? entry.createdAt);
            const isCheckpoint = entry.kind === "checkpoint";
            const badge = entry.isCurrent
              ? "当前进度"
              : isCheckpoint
                ? "书签快照"
                : "世界线分支";
            const actionLabel = entry.isCurrent
              ? "继续阅读"
              : isCheckpoint
                ? "由此分叉继续"
                : "切回此进度";

            return (
              <article
                key={entry.number}
                className={`vn-save-card ${entry.isCurrent ? "is-current" : ""} ${isCheckpoint ? "is-checkpoint" : ""}`}
              >
                <div className="vn-save-media">
                  {thumb ? (
                    <img className="vn-save-img" src={thumb} alt="" loading="lazy" />
                  ) : (
                    <div className="vn-save-img-fallback" />
                  )}
                  <span className="vn-save-badge">{badge}</span>
                  {gameStamp && <span className="vn-save-stamp">{gameStamp}</span>}
                </div>

                <header className="vn-save-head">
                  <h3 className="vn-save-title">
                    <button
                      type="button"
                      className="vn-save-action"
                      disabled={busy}
                      onClick={() =>
                        isCheckpoint ? onLoadCheckpoint(entry.number) : onResumeBranch(entry.number)
                      }
                    >
                      {entry.label}
                    </button>
                  </h3>
                  {entry.meta?.location && (
                    <span className="vn-save-loc">{entry.meta.location}</span>
                  )}
                </header>

                <p className="vn-save-excerpt">
                  {entry.meta?.excerpt
                    ? `「${entry.meta.excerpt}」`
                    : entry.meta?.openingRequired
                      ? "尚未推开侍奉部的门。"
                      : "安静的放学后时光。"}
                </p>

                <footer className="vn-save-foot">
                  <span className="vn-save-time">{realStamp}</span>
                  <div className="vn-save-foot-right">
                    <span className="vn-save-cta">{actionLabel}</span>
                    <button
                      type="button"
                      className={`vn-save-delete-btn ${confirmDeleteNum === entry.number ? "is-confirm" : ""}`}
                      disabled={busy}
                      onClick={e => {
                        e.stopPropagation();
                        if (confirmDeleteNum === entry.number) {
                          setConfirmDeleteNum(null);
                          void onDeleteSave(entry.number);
                        } else {
                          setConfirmDeleteNum(entry.number);
                          window.setTimeout(() => {
                            setConfirmDeleteNum(prev => (prev === entry.number ? null : prev));
                          }, 2600);
                        }
                      }}
                    >
                      {confirmDeleteNum === entry.number ? "确认删除？" : "删除"}
                    </button>
                  </div>
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
