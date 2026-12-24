import type { RefObject } from "react";
import { IconSend } from "./Icons.tsx";

interface ActionComposerProps {
  inputRef: RefObject<HTMLInputElement | null>;
  draft: string;
  unsent: string | null;
  hasActors: boolean;
  busy: boolean;
  canWaitObserve: boolean;
  onChangeDraft: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onSendRawDialogue: () => void;
  onObserve: () => void;
}

export function ActionComposer({
  inputRef,
  draft,
  unsent,
  hasActors,
  busy,
  canWaitObserve,
  onChangeDraft,
  onSubmit,
  onSendRawDialogue,
  onObserve,
}: ActionComposerProps) {
  return (
    <div className="vn-reply-overlay">
      <form className="vn-quote-bar" onSubmit={onSubmit}>
        <span className="vn-quote-mark" aria-hidden="true">「</span>
        <input
          ref={inputRef}
          className="vn-input"
          value={draft}
          disabled={busy}
          onChange={e => onChangeDraft(e.target.value)}
          placeholder={hasActors ? "说些什么，或描述你的行动……" : "输入行动，例如等待或前往相邻地点"}
        />
        <span className="vn-quote-mark" aria-hidden="true">」</span>
        {unsent === draft && hasActors && (
          <button type="button" className="vn-models-mini-btn" disabled={busy} onClick={onSendRawDialogue}>
            仅作对白
          </button>
        )}
        {!draft.trim() && (
          <button
            type="button"
            className="vn-models-mini-btn"
            disabled={busy || !canWaitObserve}
            title="暂不开口，让现场自然发展"
            onClick={onObserve}
          >
            静观
          </button>
        )}
        <button type="submit" className="vn-send-btn" disabled={busy || !draft.trim()} aria-label="发送">
          <IconSend size={15} />
        </button>
      </form>
    </div>
  );
}
