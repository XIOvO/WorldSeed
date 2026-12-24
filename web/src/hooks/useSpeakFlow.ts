import { useRef, useState } from "react";
import { api } from "../api.ts";
import type { ActionPreview, NarrativePreview, PlayerStateProjection, TranscriptLine } from "../types.ts";

export function formatErrorMessage(raw: string): string {
  if (raw.includes("pi_response_invalid")) return "角色回复格式异常，请检查对话记录后重试。";
  if (raw.includes("dialogue_recipient")) return "请重新选择在场的回应角色，最多 8 人。";
  if (raw === "turn_cancelled" || raw.includes("AbortError")) return "已取消本次回应。";
  if (raw.includes("player_world_busy")) return "上一轮行动仍在处理中，请稍候。";
  if (raw.includes("no_actors_present")) return "当前地点没有可对话的角色。";
  if (raw.includes("timeout")) return "模型响应超时，已保留原状态，可重新尝试。";
  if (raw.includes("rate_limit") || raw.includes("429")) return "请求过于频繁，请稍后重试。";
  return raw;
}

export function useSpeakFlow(opts: {
  state: PlayerStateProjection | null;
  busy: boolean;
  setBusy: (b: boolean) => void;
  setError: (e: string | null) => void;
  applyNewState: (next: PlayerStateProjection, mode?: "initial" | "reset" | "update") => void;
  runAction: (fn: () => Promise<PlayerStateProjection>, mode?: "update" | "reset", recoverDraft?: string) => Promise<void>;
  showPlayerEcho: (text: string, location: string) => void;
  syncTranscript: (transcript: readonly TranscriptLine[], mode: "initial" | "reset" | "update") => boolean;
  shouldAutoOpenRef: { current: boolean };
}) {
  const {
    state,
    busy,
    setBusy,
    setError,
    applyNewState,
    runAction,
    showPlayerEcho,
    syncTranscript,
    shouldAutoOpenRef,
  } = opts;

  const turnAbortRef = useRef<AbortController | null>(null);
  const [turnProgress, setTurnProgress] = useState<{ actor: string; step: number; total: number } | null>(null);
  const [pendingAction, setPendingAction] = useState<ActionPreview | null>(null);
  const [draft, setDraft] = useState("");
  const [reviewing, setReviewing] = useState<{ text: string; review: NarrativePreview } | null>(null);
  const [choosing, setChoosing] = useState<{ text: string; action?: ActionPreview } | null>(null);
  const [unsent, setUnsent] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);

  async function sendSpokenText(text: string, recipients?: string[], follow?: NarrativePreview, original = text) {
    if (!state || state.actors.length === 0) {
      setDraft(text);
      setComposerOpen(true);
      setError("当前没有可回应的人，已保留原文。");
      return;
    }
    let delivered = false;
    showPlayerEcho(text, state.location);
    const ac = new AbortController();
    turnAbortRef.current = ac;
    const targets = recipients?.length ? recipients : [];

    await runAction(async () => {
      try {
        const spokenState = await api.speakStream(
          text,
          targets,
          {
            onThinking: info => setTurnProgress(info),
            onPartial: partialState => {
              setTurnProgress(null);
              applyNewState(partialState, "update");
            },
          },
          ac.signal,
          follow?.destination ? undefined : follow?.action,
        );
        delivered = true;
        if (!follow || ac.signal.aborted) return spokenState;
        const replies = spokenState.transcript.slice(state.transcript.length).filter(l => l.speaker);
        const interrupted =
          spokenState.location !== state.location ||
          replies.some(l => /[？?]/u.test(l.text)) ||
          spokenState.story?.moments.some(
            m => /[？?]/u.test(m.text) && !state.story?.moments.some(old => old.actor === m.actor && old.text === m.text),
          );
        if (interrupted) return spokenState;
        const goal = follow.goal;
        if (!goal && !follow.seconds) return spokenState;
        applyNewState(spokenState, "update");
        if (goal) return api.travel(goal, follow.companion);
        return api.wait(follow.seconds);
      } catch (err) {
        if (!delivered) {
          const latest = await api.getState().catch(() => null);
          const committed = latest?.transcript
            .slice(state.transcript.length)
            .some(l => l.speaker === null && l.text === text);
          if (latest) applyNewState(latest, "update");
          if (!committed && err instanceof Error && err.message.includes("dialogue_recipient_required") && state.actors.length > 1) {
            syncTranscript(latest?.transcript ?? state.transcript, "reset");
            setChoosing({ text });
            return latest ?? state;
          }
          if (!committed) {
            syncTranscript(latest?.transcript ?? state.transcript, "reset");
            setDraft(original);
            setComposerOpen(true);
          }
        }
        throw err;
      } finally {
        if (turnAbortRef.current === ac) turnAbortRef.current = null;
        setTurnProgress(null);
      }
    });
  }

  async function handleSpeak(e: React.FormEvent, narrative = false) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy || !state) return;
    setDraft("");
    setComposerOpen(false);
    shouldAutoOpenRef.current = false;
    setError(null);
    setUnsent(null);

    let recipients: string[] | undefined;
    let spoken = text;
    setBusy(true);
    try {
      const interpreted = await api.interpretAction(text, narrative);
      if (interpreted.kind === "narrative") {
        if (interpreted.sceneCursor && !narrative) {
          applyNewState(await api.continueScene(interpreted.sceneCursor, new AbortController().signal), "update");
          return;
        }
        if (narrative || interpreted.unresolvedFollow) {
          setReviewing({ text, review: interpreted });
          return;
        }
        const { action, speech, actor, goal, destination, seconds, thought } = interpreted;
        if (speech && !state.actors.length) {
          setReviewing({ text, review: interpreted });
          return;
        }
        if (speech && state.actors.length) {
          if (destination && !goal) {
            setReviewing({ text, review: interpreted });
            return;
          }
          if (goal && /(?:到达|到了|走进|走到|去|来到|回到|到.{1,12}后)/u.test(text.slice(0, Math.max(0, text.indexOf(speech))))) {
            const moved = await api.travel(goal, interpreted.companion, interpreted.knock);
            applyNewState(moved, "update");
            if (moved.actors.length) {
              await sendSpokenText(speech, actor && moved.actors.includes(actor) ? [actor] : [], undefined, text);
            } else {
              setDraft(speech);
              setComposerOpen(true);
              setError("已到达" + moved.location + "，但这里暂时没有人在，未发送的台词已为你保留。");
            }
            return;
          }
          await sendSpokenText(speech, actor ? [actor] : [], interpreted, text);
          return;
        }
        if (goal) {
          const moved = await api.travel(goal, interpreted.companion, interpreted.knock);
          applyNewState(moved, "update");
          if (moved.location !== goal) {
            setDraft(text);
            setComposerOpen(true);
            setError("未能前往" + goal + "，原文已保留。");
          }
        } else if (
          destination ||
          (!action && !thought && !seconds && !/^[…。.\s]+$|沉默|没(?:有)?说|默不作声|暗自|思考|沉思|心想|心中|心里|内心/u.test(text))
        ) {
          setReviewing({ text, review: interpreted });
        } else {
          applyNewState(await api.wait(seconds || 5, action), "update");
        }
        return;
      }

      if (interpreted.kind === "confirmation") {
        setPendingAction(interpreted.preview);
        return;
      }
      if (interpreted.kind !== "dialogue") {
        if (interpreted.kind === "clarify" && state.actors.length > 0 && !narrative) {
          await sendSpokenText(text, [], undefined, text);
          return;
        }
        setDraft(text);
        setComposerOpen(true);
        setUnsent(text);
        setError(
          interpreted.kind === "clarify"
            ? "没有明确判定为对白或可执行动作。请调整输入，原文未发送。"
            : "判断服务暂不可用，原文已保留。",
        );
        return;
      }
      if (narrative && state.actors.length > 1) {
        setChoosing({ text: interpreted.speech || text });
        return;
      }
      recipients = interpreted.recipients;
      spoken = interpreted.speech || text;
    } catch (err) {
      setDraft(text);
      setComposerOpen(true);
      setError("操作未完成，原文已保留。" + formatErrorMessage(err instanceof Error ? err.message : ""));
      return;
    } finally {
      setBusy(false);
    }

    if (state.actors.length === 0) {
      setDraft(text);
      setComposerOpen(true);
      setError("当前地点没有可对话的角色。可以输入移动或等待指令，也可以使用左上角移动菜单。");
      return;
    }
    void sendSpokenText(spoken, recipients, undefined, text);
  }

  function handleConfirmPendingAction() {
    if (!pendingAction || !state) return;
    const target = pendingAction;
    setPendingAction(null);
    if (target.speech && target.action.id !== "navigation.invite" && state.actors.length > 1) {
      const words = target.speech;
      const named = state.actors.filter(a => words.includes(a)).slice(0, 2);
      const lead = state.story?.moments.at(-1)?.actor;
      const targets = named.length ? named : lead && state.actors.includes(lead) ? [lead] : [];
      if (!targets.length) {
        setChoosing({ text: words, action: target });
        return;
      }
      void runAction(async () => (await api.confirmAction(target.id, targets)).state, "update", target.input);
      return;
    }
    void runAction(async () => (await api.confirmAction(target.id, [])).state, "update", target.input);
  }

  async function handleCancelPendingAction(speakInstead: boolean) {
    if (!pendingAction) return;
    const target = pendingAction;
    setPendingAction(null);
    try {
      await api.cancelAction(target.id);
    } catch {
      // Ignore stale cancel errors.
    }
    if (speakInstead && state && state.actors.length > 0) void sendSpokenText(target.input);
    else {
      setDraft(target.input);
      setComposerOpen(true);
    }
  }

  return {
    turnAbortRef,
    turnProgress,
    pendingAction,
    setPendingAction,
    draft,
    setDraft,
    reviewing,
    setReviewing,
    choosing,
    setChoosing,
    unsent,
    setUnsent,
    composerOpen,
    setComposerOpen,
    sendSpokenText,
    handleSpeak,
    handleConfirmPendingAction,
    handleCancelPendingAction,
  };
}
