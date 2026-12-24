import { useEffect, useRef } from "react";
import type { TranscriptLine } from "../types.ts";

interface BacklogViewProps {
  transcript: TranscriptLine[];
  playerName: string;
  showSubtitles?: boolean;
}

/** Two-column script-manuscript backlog layout; auto-scrolls to the latest line. */
export function BacklogView({ transcript, playerName, showSubtitles = true }: BacklogViewProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "instant" as ScrollBehavior });
  }, [transcript.length]);

  if (transcript.length === 0) {
    return <div className="vn-script-empty">尚无对话记录。</div>;
  }

  return (
    <div className="vn-script-list">
      {transcript.map((line, idx) => {
        const speaker = line.speaker === null ? playerName : line.speaker;
        const prevSpeaker = idx > 0 ? (transcript[idx - 1].speaker === null ? playerName : transcript[idx - 1].speaker) : null;
        const showSpeaker = speaker !== prevSpeaker;
        return (
          <div key={line.index} className={`vn-script-row ${showSpeaker ? "is-new-speaker" : ""}`}>
            <div className="vn-script-speaker">{showSpeaker ? speaker : ""}</div>
            <div className="vn-script-line">
              {line.parts && line.parts.length > 0 ? (
                line.parts.map((part, pIdx) => (
                  <div
                    key={pIdx}
                    className={part.type === "action" ? "vn-script-part-action" : "vn-script-part-dialogue"}
                  >
                    {part.type === "dialogue" && !part.text.trim().startsWith("「") ? `「${part.text}」` : part.text}
                  </div>
                ))
              ) : (
                line.text
              )}
              {showSubtitles && line.subtitle && (
                <div className="vn-script-subtitle">{line.subtitle}</div>
              )}
            </div>
          </div>
        );
      })}
      <div ref={bottomRef} />
    </div>
  );
}
