import { useState } from "react";
import type { SavesOverview, TranscriptLine } from "../types.ts";
import { BacklogView } from "./BacklogView.tsx";
import { IconClose } from "./Icons.tsx";
import { ModelsPanel } from "./ModelsPanel.tsx";
import { SaveLoadPanel } from "./SaveLoadPanel.tsx";
import { SettingsPanel, type SettingsPanelProps } from "./SettingsPanel.tsx";
import { WorldTools } from "./WorldTools.tsx";
import { DebugPanel } from "../debug/DebugPanel.tsx";

export type SystemTab = "overview" | "saves" | "move" | "backlog" | "settings" | "models" | "debug";

interface SystemMenuProps {
  openingAnswers?:Record<string,string>;
  initialTab?: SystemTab;
  titleMode?: boolean;
  logoUrl?: string | null;
  location: string;
  dateLabel: string;
  periodLabel: string;
  hhmm: string;
  exits: string[];
  timeOfDay: "day" | "sunset" | "night";
  transcript: TranscriptLine[];
  playerName: string;
  saves: SavesOverview | null;
  canSaveCurrent: boolean;
  debugAvailable?: boolean;
  sceneDebug?:import("react").ReactNode;
  busy: boolean;
  settings: SettingsPanelProps;
  onClose: () => void;
  onMove: (destination: string) => void;
  onWait: () => void;
  onSaveCheckpoint: (label: string) => Promise<void>;
  onLoadCheckpoint: (number: number) => void;
  onResumeBranch: (number: number) => void;
  onDeleteSave: (number: number) => Promise<void>;
  onOpenStudio: () => void;
  onReturnTitle: () => void;
}

const LOCATION_BG_ID: Record<string, string> = {
  侍奉部部室: "bg02",
  教室: "bg03",
  走廊: "bg04",
};

function thumbUrlFor(location: string, timeOfDay: "day" | "sunset" | "night"): string | null {
  const id = LOCATION_BG_ID[location];
  if (!id) return null;
  const variant = timeOfDay === "sunset" ? "sunset" : "day";
  return `/pack/bg/${id}/${variant}.png`;
}

/**
 * Full-screen asymmetric book-index system overlay inspired by Tsukihime Remake
 * and Persona 3 Reload: left numbered serif index, right spacious dynamic pane
 * separated by a vertical hairline.
 */
export function SystemMenu({
  openingAnswers,
  initialTab = "overview",
  titleMode = false,
  logoUrl = null,
  location,
  dateLabel,
  periodLabel,
  hhmm,
  exits,
  timeOfDay,
  transcript,
  playerName,
  saves,
  canSaveCurrent,
  sceneDebug,debugAvailable = false,
  busy,
  settings,
  onClose,
  onMove,
  onWait,
  onSaveCheckpoint,
  onLoadCheckpoint,
  onResumeBranch,
  onDeleteSave,
  onOpenStudio,
  onReturnTitle,
}: SystemMenuProps) {
  const [tab, setTab] = useState<SystemTab>(
    titleMode
      ? initialTab === "saves" || initialTab === "models" || (initialTab === "debug" && debugAvailable)
        ? initialTab
        : "settings"
      : initialTab,
  );
  const [logoFailed, setLogoFailed] = useState(false);
  const lastLine = transcript.at(-1) ?? null;

  return (
    <div className="vn-sys-overlay" onClick={onClose}>
      <div className="vn-sys-layout" onClick={e => e.stopPropagation()}>
        <aside className="vn-sys-index">
          <div className="vn-sys-meta">
            {logoUrl && !logoFailed && (
              <img
                className="vn-sys-logo"
                src={logoUrl}
                alt=""
                aria-hidden="true"
                draggable={false}
                onError={() => setLogoFailed(true)}
              />
            )}
            <div className="vn-sys-date">
              {titleMode
                ? tab === "saves"
                  ? "世界线与书签"
                  : tab === "models"
                    ? "LLM · Jev · Embedding"
                    : tab === "debug"
                      ? "只读观测 · 事件与记忆"
                      : "界面与声音"
                : `${dateLabel}　${periodLabel} ${hhmm}`}
            </div>
            <h2 className="vn-sys-heading">
              {titleMode
                ? tab === "saves"
                  ? "读取存档"
                  : tab === "models"
                    ? "模型接入"
                    : tab === "debug"
                      ? "开发者面板"
                      : "环境设定"
                : location || "侍奉部"}
            </h2>
            <div className="vn-sys-rule" aria-hidden="true">
              <span />
              <span />
            </div>
          </div>

          <nav className="vn-sys-nav" aria-label="系统目录">
            <button className={`vn-sys-link ${tab==="overview"?"is-active":""}`} onClick={()=>setTab("overview")}>
              <span className="vn-sys-num">00</span><span>档案与世界</span>
            </button>
            {!titleMode && (
              <>
                <button className="vn-sys-link" onClick={onClose}>
                  <span className="vn-sys-num">01</span>
                  <span>返回故事</span>
                </button>
                <button
                  className={`vn-sys-link ${tab === "saves" ? "is-active" : ""}`}
                  onClick={() => setTab("saves")}
                >
                  <span className="vn-sys-num">02</span>
                  <span>存读档</span>
                </button>
                <button
                  className={`vn-sys-link ${tab === "move" ? "is-active" : ""}`}
                  onClick={() => setTab("move")}
                >
                  <span className="vn-sys-num">03</span>
                  <span>移动与时间</span>
                </button>
                <button
                  className={`vn-sys-link ${tab === "backlog" ? "is-active" : ""}`}
                  onClick={() => setTab("backlog")}
                >
                  <span className="vn-sys-num">04</span>
                  <span>对话记录</span>
                  <span className="vn-sys-count">{transcript.length}</span>
                </button>
                <button className="vn-sys-link" onClick={onOpenStudio}>
                  <span className="vn-sys-num">05</span>
                  <span>立绘与表情</span>
                </button>
                <button
                  className={`vn-sys-link ${tab === "settings" ? "is-active" : ""}`}
                  onClick={() => setTab("settings")}
                >
                  <span className="vn-sys-num">06</span>
                  <span>环境设定</span>
                </button>
                <button
                  className={`vn-sys-link ${tab === "models" ? "is-active" : ""}`}
                  onClick={() => setTab("models")}
                >
                  <span className="vn-sys-num">07</span>
                  <span>模型接入</span>
                </button>
                {debugAvailable && (
                  <button
                    className={`vn-sys-link ${tab === "debug" ? "is-active" : ""}`}
                    onClick={() => setTab("debug")}
                  >
                    <span className="vn-sys-num">08</span>
                    <span>开发者面板</span>
                  </button>
                )}
                <div className="vn-sys-spacer" />
                <button className="vn-sys-link vn-sys-link-muted" onClick={onReturnTitle}>
                  <span className="vn-sys-num">{debugAvailable ? "09" : "08"}</span>
                  <span>返回标题</span>
                </button>
              </>
            )}

            {titleMode && (
              <>
                <button
                  className={`vn-sys-link ${tab === "saves" ? "is-active" : ""}`}
                  onClick={() => setTab("saves")}
                >
                  <span className="vn-sys-num">01</span>
                  <span>读取存档</span>
                </button>
                <button
                  className={`vn-sys-link ${tab === "settings" ? "is-active" : ""}`}
                  onClick={() => setTab("settings")}
                >
                  <span className="vn-sys-num">02</span>
                  <span>环境设定</span>
                </button>
                <button
                  className={`vn-sys-link ${tab === "models" ? "is-active" : ""}`}
                  onClick={() => setTab("models")}
                >
                  <span className="vn-sys-num">03</span>
                  <span>模型接入</span>
                </button>
                {debugAvailable && (
                  <button
                    className={`vn-sys-link ${tab === "debug" ? "is-active" : ""}`}
                    onClick={() => setTab("debug")}
                  >
                    <span className="vn-sys-num">04</span>
                    <span>开发者面板</span>
                  </button>
                )}
                <div className="vn-sys-spacer" />
                <button className="vn-sys-link vn-sys-link-muted" onClick={onClose}>
                  <span className="vn-sys-num">{debugAvailable ? "05" : "04"}</span>
                  <span>返回标题</span>
                </button>
              </>
            )}
          </nav>
        </aside>

        <section className="vn-sys-pane">
          <div className="vn-sys-pane-head">
            <span className="vn-sys-pane-title">
              {tab === "overview"
                ? "档案与世界"
                : tab === "saves"
                  ? "世界线与书签"
                  : tab === "move"
                    ? "移动与时间"
                    : tab === "backlog"
                      ? "对话记录"
                      : tab === "models"
                        ? "模型接入"
                        : tab === "debug"
                          ? "开发者面板"
                          : "环境设定"}
            </span>
            <button className="vn-icon-close" onClick={onClose} aria-label="关闭">
              <IconClose size={15} />
            </button>
          </div>

          <div className="vn-sys-pane-body">
            {tab === "overview" && (
              <div className="vn-sys-overview">
                <WorldTools answers={openingAnswers}/>
                {thumbUrlFor(location, timeOfDay) && (
                  <div className="vn-sys-postcard">
                    <img
                      src={thumbUrlFor(location, timeOfDay)!}
                      alt={location}
                      onError={e => {
                        (e.currentTarget.parentElement as HTMLElement).style.display = "none";
                      }}
                    />
                    <div className="vn-sys-postcard-caption">
                      <span>{location}</span>
                      <span>{hhmm}</span>
                    </div>
                  </div>
                )}
                {lastLine ? (
                  <blockquote className="vn-sys-quote">
                    <p>「{lastLine.text}」</p>
                    <footer>—— {lastLine.speaker === null ? playerName : lastLine.speaker}</footer>
                  </blockquote>
                ) : (
                  <p className="vn-sys-quiet">{openingAnswers?.["opening-scene"]}</p>
                )}
              </div>
            )}

            {tab === "saves" && (
              <SaveLoadPanel
                saves={saves}
                canSaveCurrent={canSaveCurrent}
                busy={busy}
                onSaveCheckpoint={onSaveCheckpoint}
                onLoadCheckpoint={onLoadCheckpoint}
                onResumeBranch={onResumeBranch}
                onDeleteSave={onDeleteSave}
              />
            )}

            {tab === "move" && (
              <div className="vn-move-pane">
                <div className="vn-section-head">
                  <span>前往相邻地点</span>
                </div>
                <div className="vn-postcard-grid">
                  {exits.map(dest => {
                    const thumb = thumbUrlFor(dest, timeOfDay);
                    return (
                      <button
                        key={dest}
                        className="vn-place-card"
                        disabled={busy}
                        onClick={() => onMove(dest)}
                      >
                        <div className="vn-place-thumb">
                          {thumb && (
                            <img
                              src={thumb}
                              alt={dest}
                              onError={e => {
                                e.currentTarget.style.display = "none";
                              }}
                            />
                          )}
                        </div>
                        <div className="vn-place-name">{dest}</div>
                      </button>
                    );
                  })}
                </div>

                <div className="vn-section-head" style={{ marginTop: 28 }}>
                  <span>停留</span>
                </div>
                <button className="vn-wait-card" disabled={busy} onClick={onWait}>
                  <span>在{location}稍候片刻</span>
                  <span className="vn-wait-sub">推移三十分钟</span>
                </button>
              </div>
            )}

            {tab === "backlog" && <BacklogView transcript={transcript} playerName={playerName} showSubtitles={settings.showSubtitles} />}

            {tab === "settings" && <SettingsPanel {...settings} />}

            {tab === "models" && <ModelsPanel />}

            {tab === "debug" && debugAvailable && <>{sceneDebug}<DebugPanel embedded /></>}
          </div>
        </section>
      </div>
    </div>
  );
}
