import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { formatMessagePreview } from "../components/PhonePanel.tsx";
import type { PhoneStateView, PlayerStateProjection } from "../types.ts";

export function usePhoneNotifications(opts: {
  setBusy: (b: boolean) => void;
  setError: (e: string | null) => void;
  setState: (s: PlayerStateProjection) => void;
  closeOtherOverlays: () => void;
}) {
  const { setBusy, setError, setState, closeOtherOverlays } = opts;
  const lastUnreadRef = useRef<number>(0);
  const phoneToastTimerRef = useRef<number | null>(null);

  const [phoneState, setPhoneState] = useState<PhoneStateView | null>(null);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [phoneThreadId, setPhoneThreadId] = useState<number | null>(null);
  const [phoneToast, setPhoneToast] = useState<{ threadId: number; title: string; text: string } | null>(null);

  useEffect(() => {
    return () => {
      if (phoneToastTimerRef.current !== null) window.clearTimeout(phoneToastTimerRef.current);
    };
  }, []);

  const applyPhoneState = useCallback(
    (next: PhoneStateView | null, notify = false) => {
      if (!next) return;
      if (notify && !phoneOpen && next.unreadTotal > lastUnreadRef.current) {
        const unreadConv = next.inbox.find(c => c.unread > 0 && c.latest);
        if (unreadConv?.latest) {
          if (phoneToastTimerRef.current !== null) window.clearTimeout(phoneToastTimerRef.current);
          setPhoneToast({
            threadId: unreadConv.id,
            title: unreadConv.latest.actor ?? unreadConv.title,
            text: formatMessagePreview(unreadConv.latest.text, unreadConv.latest.stickerLabel),
          });
          phoneToastTimerRef.current = window.setTimeout(() => {
            setPhoneToast(null);
            phoneToastTimerRef.current = null;
          }, 3600);
        }
      }
      lastUnreadRef.current = next.unreadTotal;
      setPhoneState(next);
    },
    [phoneOpen],
  );

  const togglePhone = useCallback(
    (threadId?: number | null) => {
      closeOtherOverlays();
      setPhoneToast(null);
      if (typeof threadId === "number") {
        setPhoneThreadId(threadId);
        setPhoneOpen(true);
        void api.getPhone().then(p => applyPhoneState(p, false)).catch(() => {});
        return;
      }
      setPhoneOpen(prev => {
        const next = !prev;
        if (next) void api.getPhone().then(p => applyPhoneState(p, false)).catch(() => {});
        return next;
      });
    },
    [applyPhoneState, closeOtherOverlays],
  );

  const runPhoneAction = useCallback(
    async (fn: () => Promise<PhoneStateView>) => {
      setBusy(true);
      setError(null);
      try {
        const next = await fn();
        applyPhoneState(next, false);
        void api.getState().then(s => setState(s)).catch(() => {});
      } catch (err) {
        setError(err instanceof Error ? err.message : "手机操作未能完成");
      } finally {
        setBusy(false);
      }
    },
    [applyPhoneState, setBusy, setError, setState],
  );

  return {
    phoneState,
    phoneOpen,
    setPhoneOpen,
    phoneThreadId,
    setPhoneThreadId,
    phoneToast,
    setPhoneToast,
    applyPhoneState,
    togglePhone,
    runPhoneAction,
  };
}
