import type { PlaybackStep } from "../hooks/usePlaybackQueue.ts";
import type { UiTheme } from "../theme.ts";
import { CornerFold, CornerMarks, DialogueRule, IconCaret } from "./Icons.tsx";

interface SpeakerMeta {
  family: string;
  given?: string;
  subtitle?: string;
  watermark?: string;
}

interface DialogueBoxProps {
  uiTheme: UiTheme;
  error: string | null;
  turnProgress: { actor: string; step: number; total: number } | null;
  speakerName: string | null;
  speakerMeta: SpeakerMeta | null;
  activeLine: PlaybackStep | null;
  displayedText: string;
  showSubtitles: boolean;
  isTyping: boolean;
  queueLength: number;
  isWaitingReply: boolean;
  location: string;
  openingScene?: string;
  hasActors: boolean;
  onDismissError: () => void;
  onCancelTurn: () => void;
  onAdvance: () => void;
}

export function DialogueBox({
  uiTheme,
  error,
  turnProgress,
  speakerName,
  speakerMeta,
  activeLine,
  displayedText,
  showSubtitles,
  isTyping,
  queueLength,
  isWaitingReply,
  location,
  openingScene,
  hasActors,
  onDismissError,
  onCancelTurn,
  onAdvance,
}: DialogueBoxProps) {
  const formatDialogue = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return text;
    if (trimmed.startsWith("「") && trimmed.endsWith("」")) return text;
    return `「${text}${isTyping ? "" : "」"}`;
  };

  const renderBody = () =>
    activeLine ? (
      <>
        <p className="vn-box-text">
          {activeLine.kind === "dialogue" ? formatDialogue(displayedText) : displayedText}
        </p>
        {showSubtitles && activeLine.subtitle && !isTyping && (
          <p className="vn-box-subtitle">{activeLine.subtitle}</p>
        )}
      </>
    ) : (
      openingScene ? <p className="vn-box-text" style={{whiteSpace:"pre-wrap",maxHeight:"25vh",overflowY:"auto"}}>{openingScene}</p> :
      <p className="vn-box-text vn-box-hint">
        {hasActors ? `放学后的${location}很安静。` : `${location}里空无一人。`}
      </p>
    );

  const renderCaret = (cls: string) =>
    (isTyping || queueLength > 0 || isWaitingReply) && (
      <span className={cls}>
        {queueLength > 0 && !isTyping && <span className="vn-caret-count">+{queueLength}</span>}
        <span className={`vn-caret-icon ${isWaitingReply ? "is-idle" : ""}`}>
          <IconCaret />
        </span>
      </span>
    );

  if (uiTheme === "cloud") {
    return (
      <section className="vn-cloud-wrap">
        {error && (
          <div className="vn-error">
            <span>{error}</span>
            <button type="button" className="vn-error-close" onClick={onDismissError} aria-label="关闭提示">
              ×
            </button>
          </div>
        )}
        {turnProgress && (
          <div className="vn-turn-progress" role="status">
            <span className="vn-turn-dot" aria-hidden="true" />
            <span>
              {turnProgress.actor} 正在思考…（{turnProgress.step}/{turnProgress.total}）
            </span>
            <button type="button" className="vn-turn-cancel" onClick={onCancelTurn}>
              取消
            </button>
          </div>
        )}

        <div className="vn-cloud-name-row">
          {speakerName && speakerMeta && (
            <div key={speakerName} className="vn-cloud-name">
              {speakerMeta.subtitle && <span className="vn-name-ruby">{speakerMeta.subtitle}</span>}
              <span className="vn-name-display">
                <span className="vn-name-lead">{speakerMeta.family[0]}</span>
                <span>{speakerMeta.family.slice(1)}</span>
                {speakerMeta.given && <span className="vn-name-given">{speakerMeta.given}</span>}
              </span>
            </div>
          )}
        </div>

        <div className="vn-cloud-box-shell">
          <div className="vn-cloud-backing" />
          <div className="vn-cloud-box vn-paper-tex" onClick={onAdvance}>
            <CornerFold />
            <CornerMarks />
            {renderBody()}
            {renderCaret("vn-cloud-caret")}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="vn-tea-stage" onClick={onAdvance}>
      <div className="vn-tea-inner">
        {error && (
          <div className="vn-error" onClick={e => e.stopPropagation()}>
            <span>{error}</span>
            <button type="button" className="vn-error-close" onClick={onDismissError} aria-label="关闭提示">
              ×
            </button>
          </div>
        )}
        {turnProgress && (
          <div className="vn-turn-progress" role="status" onClick={e => e.stopPropagation()}>
            <span className="vn-turn-dot" aria-hidden="true" />
            <span>
              {turnProgress.actor} 正在思考…（{turnProgress.step}/{turnProgress.total}）
            </span>
            <button type="button" className="vn-turn-cancel" onClick={onCancelTurn}>
              取消
            </button>
          </div>
        )}

        <div className="vn-tea-name-area">
          {speakerName && speakerMeta && (
            <div key={speakerName} className="vn-tea-name-lockup">
              {speakerMeta.watermark && (
                <span className="vn-name-watermark" aria-hidden="true">{speakerMeta.watermark}</span>
              )}
              {speakerMeta.subtitle && <span className="vn-name-ruby">{speakerMeta.subtitle}</span>}
              <span className="vn-name-display">
                <span className="vn-name-lead">{speakerMeta.family[0]}</span>
                <span>{speakerMeta.family.slice(1)}</span>
                {speakerMeta.given && <span className="vn-name-given">{speakerMeta.given}</span>}
              </span>
            </div>
          )}
        </div>

        <DialogueRule key={speakerName ?? "none"} />

        <div className="vn-tea-body">
          {renderBody()}
          {renderCaret("vn-tea-caret")}
        </div>
      </div>
    </section>
  );
}
