import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StageController } from "../stage/StageController.ts";
import { formatShortDate, TIME_ZH, WEEKDAY_ZH } from "../theme.ts";
import type { PlayerStateProjection } from "../types.ts";

export interface TransitionBanner {
  key: number;
  dateLabel: string;
  location: string;
  periodLabel: string;
}

export function useStageSession(opts: {
  screen: "title" | "play";
  state: PlayerStateProjection | null;
  studioOpen: boolean;
  studioActor: string;
  phoneOpen: boolean;
  lipTestActor: string | null;
  isTyping: boolean;
  activeLine: { speaker: string | null; kind?: string } | null;
}) {
  const { screen, state, studioOpen, studioActor, phoneOpen, lipTestActor, isTyping, activeLine } = opts;
  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<StageController | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const [transition, setTransition] = useState<TransitionBanner | null>(null);

  useEffect(() => {
    const host = stageHostRef.current;
    if (!host) return;
    const stage = new StageController(host);
    stageRef.current = stage;
    return () => {
      stage.destroy();
      stageRef.current = null;
      if (transitionTimerRef.current !== null) window.clearTimeout(transitionTimerRef.current);
    };
  }, []);

  const triggerTransition = useCallback((next: PlayerStateProjection) => {
    if (transitionTimerRef.current !== null) window.clearTimeout(transitionTimerRef.current);
    const dateLabel = next.clock
      ? `${formatShortDate(next.clock.date)} · 星期${WEEKDAY_ZH[next.clock.weekday] ?? ""}`
      : "";
    setTransition({
      key: Date.now(),
      dateLabel,
      location: next.location,
      periodLabel: TIME_ZH[next.timeOfDay],
    });
    transitionTimerRef.current = window.setTimeout(() => {
      setTransition(null);
      transitionTimerRef.current = null;
    }, 980);
  }, []);

  const highlightedActorId = useMemo(() => {
    if (lipTestActor) return lipTestActor;
    if (studioOpen && studioActor) return studioActor;
    if (activeLine?.speaker) return activeLine.speaker;
    return null;
  }, [activeLine, lipTestActor, studioOpen, studioActor]);

  const studioSide = useMemo<"left" | "right">(() => {
    if (!state || state.actors.length < 2) return "right";
    const idx = state.actors.indexOf(studioActor);
    return idx >= state.actors.length / 2 ? "left" : "right";
  }, [state, studioActor]);

  useEffect(() => {
    if (!state || !stageRef.current) return;
    const isStudioLeft = studioOpen && studioSide === "left";
    const isStudioRight = studioOpen && studioSide === "right";
    stageRef.current.update({
      backgroundUrl: state.stage.backgroundUrl,
      timeOfDay: state.timeOfDay,
      actors: screen === "play" ? state.stage.actors : [],
      highlightedActorId,
      viewportInsetLeft: screen === "play" && isStudioLeft ? 340 : 0,
      viewportInsetRight: screen === "play" ? (phoneOpen ? 390 : isStudioRight ? 340 : 0) : 0,
    });
  }, [state, screen, highlightedActorId, studioOpen, studioSide, phoneOpen]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (screen !== "play") {
      stage.setSpeaking(null);
    } else if (lipTestActor) {
      stage.setSpeaking(lipTestActor);
    } else if (isTyping && activeLine?.speaker && activeLine.kind === "dialogue") {
      stage.setSpeaking(activeLine.speaker);
    } else {
      stage.setSpeaking(null);
    }
  }, [screen, lipTestActor, isTyping, activeLine]);

  return {
    stageHostRef,
    stageRef,
    transition,
    triggerTransition,
    studioSide,
  };
}
