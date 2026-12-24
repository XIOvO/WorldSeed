import { useCallback, useEffect, useRef, useState } from "react";
import type { TextSpeed } from "../components/SettingsPanel.tsx";
import type { TranscriptLine } from "../types.ts";

export interface PlaybackStep {
  index: number;
  partIndex: number;
  speaker: string | null;
  kind: "dialogue" | "action";
  text: string;
  location: string;
  emotion?: string;
  subtitle?: string;
}

const SPEED_MS: Record<TextSpeed, { char: number; comma: number; stop: number }> = {
  slow: { char: 54, comma: 130, stop: 210 },
  normal: { char: 34, comma: 85, stop: 140 },
  fast: { char: 16, comma: 42, stop: 72 },
  instant: { char: 0, comma: 0, stop: 0 },
};

export function expandTranscriptLines(lines: readonly TranscriptLine[]): PlaybackStep[] {
  const steps: PlaybackStep[] = [];
  for (const line of lines) {
    if (line.parts && line.parts.length > 0) {
      line.parts.forEach((part, partIndex) => {
        steps.push({
          index: line.index,
          partIndex,
          speaker: line.speaker,
          kind: part.type,
          text: part.text,
          location: line.location,
          emotion: line.emotion,
          subtitle: part.type === "dialogue" && partIndex === line.parts!.length - 1 ? line.subtitle : undefined,
        });
      });
    } else {
      steps.push({
        index: line.index,
        partIndex: 0,
        speaker: line.speaker,
        kind: "dialogue",
        text: line.text,
        location: line.location,
        emotion: line.emotion,
        subtitle: line.subtitle,
      });
    }
  }
  return steps;
}

export function usePlaybackQueue(textSpeed: TextSpeed) {
  const seenTranscriptLen = useRef<number>(0);
  const [queue, setQueue] = useState<PlaybackStep[]>([]);
  const [activeLine, setActiveLine] = useState<PlaybackStep | null>(null);
  const [visibleChars, setVisibleChars] = useState(0);

  const isTyping = activeLine !== null && visibleChars < activeLine.text.length;

  useEffect(() => {
    if (queue.length === 0) return;
    if (activeLine === null || (!isTyping && activeLine.speaker === null)) {
      const [first, ...rest] = queue;
      setActiveLine(first);
      setVisibleChars(textSpeed === "instant" ? first.text.length : 0);
      setQueue(rest);
    }
  }, [queue, activeLine, isTyping, textSpeed]);

  useEffect(() => {
    if (!activeLine || visibleChars >= activeLine.text.length) return;
    if (textSpeed === "instant") {
      setVisibleChars(activeLine.text.length);
      return;
    }
    const ch = activeLine.text[visibleChars];
    const timings = SPEED_MS[textSpeed];
    const delay = /[。！？!?…]/.test(ch) ? timings.stop : /[，、：:；;]/.test(ch) ? timings.comma : timings.char;
    const timer = window.setTimeout(() => setVisibleChars(v => v + 1), delay);
    return () => window.clearTimeout(timer);
  }, [activeLine, visibleChars, textSpeed]);

  const syncTranscript = useCallback(
    (transcript: readonly TranscriptLine[], mode: "initial" | "reset" | "update"): boolean => {
      if (mode === "initial" || mode === "reset") {
        seenTranscriptLen.current = transcript.length;
        const lastRaw = transcript.at(-1) ?? null;
        const lastSteps = lastRaw ? expandTranscriptLines([lastRaw]) : [];
        const last = lastSteps.at(-1) ?? null;
        setActiveLine(last);
        setVisibleChars(last ? last.text.length : 0);
        setQueue([]);
        return false;
      }
      if (transcript.length > seenTranscriptLen.current) {
        const added = transcript.slice(seenTranscriptLen.current);
        seenTranscriptLen.current = transcript.length;
        const npcLines = added.filter(l => l.speaker !== null);
        const toPlay = expandTranscriptLines(npcLines.length > 0 ? npcLines : added);
        setQueue(prev => [...prev, ...toPlay]);
        return npcLines.length > 0;
      }
      return false;
    },
    [],
  );

  const showSceneLine = useCallback((speaker:string,text:string,location:string,afterReply:boolean)=>{
    const line:PlaybackStep={speaker,text,location,index:-2,partIndex:0,kind:"dialogue"};
    if(afterReply)setQueue(prev=>[...prev,line]);
    else {
      setQueue([]);
      setActiveLine(line);
      setVisibleChars(textSpeed==="instant"?text.length:0);
    }
  },[textSpeed]);

  const showPlayerEcho = useCallback((text: string, location: string) => {
    setActiveLine({ index: -1, partIndex: 0, speaker: null, kind: "dialogue", text, location });
    setVisibleChars(text.length);
    setQueue([]);
  }, []);

  /** Returns true if it consumed the click (revealed typing or advanced queue). */
  const advanceStep = useCallback((): boolean => {
    if (activeLine && visibleChars < activeLine.text.length) {
      setVisibleChars(activeLine.text.length);
      return true;
    }
    if (queue.length > 0) {
      const [next, ...rest] = queue;
      setActiveLine(next);
      setVisibleChars(textSpeed === "instant" ? next.text.length : 0);
      setQueue(rest);
      return true;
    }
    return false;
  }, [activeLine, visibleChars, queue, textSpeed]);

  return {
    queue,
    activeLine,
    visibleChars,
    isTyping,
    displayedText: activeLine ? activeLine.text.slice(0, visibleChars) : "",
    syncTranscript,
    showPlayerEcho,
    showSceneLine,
    advanceStep,
  };
}
