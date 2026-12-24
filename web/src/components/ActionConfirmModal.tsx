import type { ActionPreview } from "../types.ts";

function formatActionPreviewLabel(preview: ActionPreview): string {
  const { id, args } = preview.action;
  if (id === "navigation.move" && args.destination) return `前往「${args.destination}」`;
  if (id === "navigation.invite" && args.companion && args.destination) {
    return `邀请 ${args.companion} 一同前往「${args.destination}」`;
  }
  if (id === "time.wait" && args.seconds) {
    const secs = Number(args.seconds);
    if (Number.isFinite(secs) && secs >= 60) return `在此等候约 ${Math.round(secs / 60)} 分钟`;
    return `在此等候 ${args.seconds} 秒`;
  }
  const argText = Object.entries(args)
    .map(([k, v]) => `${k}=${v}`)
    .join("，");
  return argText ? `${id}（${argText}）` : id;
}

interface ActionConfirmModalProps {
  preview: ActionPreview;
  canSpeakInstead: boolean;
  busy: boolean;
  onConfirm: () => void;
  onSpeakInstead: () => void;
  onCancel: () => void;
}

export function ActionConfirmModal({
  preview,
  canSpeakInstead,
  busy,
  onConfirm,
  onSpeakInstead,
  onCancel,
}: ActionConfirmModalProps) {
  return (
    <div className="vn-confirm-overlay" role="dialog" aria-label="行动确认">
      <div className="vn-confirm-card vn-paper-tex">
        <div className="vn-confirm-eyebrow">行动确认</div>
        <div className="vn-confirm-title">{formatActionPreviewLabel(preview)}</div>
        <div className="vn-confirm-input">原输入：「{preview.input}」</div>
        <div className="vn-confirm-actions">
          <button type="button" className="vn-confirm-primary" disabled={busy} onClick={onConfirm}>
            确认执行
          </button>
          {canSpeakInstead && (
            <button type="button" className="vn-confirm-secondary" disabled={busy} onClick={onSpeakInstead}>
              仅作对话
            </button>
          )}
          <button type="button" className="vn-confirm-ghost" disabled={busy} onClick={onCancel}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
