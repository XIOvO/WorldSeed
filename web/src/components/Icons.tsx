export function IconMenu({ open, size = 18 }: { open: boolean; size?: number }) {
  if (open) {
    return (
      <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
        <path d="M4.5 4.5L13.5 13.5M13.5 4.5L4.5 13.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M3 5.5H15M3 9H15M3 12.5H15" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

export function IconMusic({ playing, size = 14 }: { playing: boolean; size?: number }) {
  if (playing) {
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className="vn-eq">
        <rect x="2.5" y="6.5" width="2" height="7" rx="1" fill="currentColor" className="vn-eq-1" />
        <rect x="7" y="3.5" width="2" height="10" rx="1" fill="currentColor" className="vn-eq-2" />
        <rect x="11.5" y="7" width="2" height="6.5" rx="1" fill="currentColor" className="vn-eq-3" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 12V4L13 2.5V10.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="4.4" cy="12" r="1.6" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="11.4" cy="10.5" r="1.6" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function IconSpark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2L9.2 6.8L14 8L9.2 9.2L8 14L6.8 9.2L2 8L6.8 6.8L8 2Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function IconLog({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.8 4H13.2M2.8 8H11M2.8 12H8.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

export function IconSettings({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.8 4.4H13.2M2.8 8H13.2M2.8 11.6H13.2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      <circle cx="5.6" cy="4.4" r="1.5" fill="var(--surface-solid)" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="10.4" cy="8" r="1.5" fill="var(--surface-solid)" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="6.8" cy="11.6" r="1.5" fill="var(--surface-solid)" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

export function IconCompass({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.25" />
      <path d="M8 4.5L9.3 8L8 11.5L6.7 8L8 4.5Z" fill="currentColor" />
    </svg>
  );
}

export function IconClock({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="5.8" stroke="currentColor" strokeWidth="1.25" />
      <path d="M8 4.8V8.2L10.4 9.6" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconEyeOff({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.2 8C3.6 5.4 5.7 4 8 4C10.3 4 12.4 5.4 13.8 8C12.4 10.6 10.3 12 8 12C5.7 12 3.6 10.6 2.2 8Z" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="8" cy="8" r="1.8" stroke="currentColor" strokeWidth="1.25" />
    </svg>
  );
}

export function IconSend({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.8 8H12.4M8.8 4.4L12.5 8L8.8 11.6" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconClose({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.8 3.8L12.2 12.2M12.2 3.8L3.8 12.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export function IconChevronDown({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.8 4.5L6 7.7L9.2 4.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Theme A ("夏日白云") folded paper corner */
export function CornerFold({ size = 20 }: { size?: number }) {
  return (
    <svg className="vn-corner-fold" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M0 0L20 20H0V0Z" fill="var(--fold-fill)" />
      <path d="M0 0L20 20" stroke="var(--border-strong)" strokeWidth="0.9" />
    </svg>
  );
}

/** Theme A ("夏日白云") delicate editorial corner ticks */
export function CornerMarks() {
  return (
    <>
      <svg className="vn-mark vn-mark-tr" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M0 1H11V12" stroke="var(--accent)" strokeWidth="1.1" fill="none" opacity="0.4" />
      </svg>
      <svg className="vn-mark vn-mark-bl" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M1 0V11H12" stroke="var(--accent)" strokeWidth="1.1" fill="none" opacity="0.4" />
      </svg>
    </>
  );
}

/** Theme B ("雪天红茶") refined Japanese book-binding double hairline (no clipart icons) */
export function DialogueRule() {
  return (
    <div className="vn-rule-wrap" aria-hidden="true">
      <span className="vn-rule-primary" />
      <span className="vn-rule-secondary" />
    </div>
  );
}

/** Whisper-quiet hairline chevron caret (no generic diamond/star clipart) */
export function IconCaret() {
  return (
    <svg width="16" height="10" viewBox="0 0 16 10" fill="none" aria-hidden="true">
      <path d="M2 2.5L8 7.8L14 2.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function OpeningEmblem() {
  return (
    <svg className="vn-open-emblem" width="150" height="150" viewBox="0 0 150 150" fill="none" aria-hidden="true">
      <circle cx="75" cy="75" r="62" stroke="currentColor" strokeWidth="0.85" strokeDasharray="3 7" opacity="0.28" />
      <circle cx="75" cy="75" r="44" stroke="currentColor" strokeWidth="0.7" opacity="0.16" />
      <path d="M75 18L132 75L75 132L18 75L75 18Z" stroke="currentColor" strokeWidth="0.8" opacity="0.18" />
    </svg>
  );
}

export function IconPhone({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.6" />
      <line x1="10.5" y1="5.5" x2="13.5" y2="5.5" />
      <circle cx="12" cy="18.2" r="0.85" fill="currentColor" stroke="none" />
    </svg>
  );
}
