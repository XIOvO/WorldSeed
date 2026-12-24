import { useEffect, useRef, useState } from "react";
import { AudioController } from "../audio/AudioController.ts";
import type { usePreferences } from "./usePreferences.ts";

export function useGameAudio(
  prefs: ReturnType<typeof usePreferences>,
  fallback: string | null,
) {
  const audioRef = useRef<AudioController | null>(null);
  const [muted, setMuted] = useState(true);
  useEffect(() => {
    const audio = new AudioController();
    audioRef.current = audio;
    return () => {
      audio.destroy();
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    audioRef.current?.setVolume(prefs.bgmVolume);
  }, [prefs.bgmVolume]);

  function handleToggleBgm() {
    const audio = audioRef.current;
    if (!audio) return;
    const url = prefs.bgmTrackUrl ?? fallback;
    setMuted(audio.toggleMute(url));
  }

  function handleChangeBgmVolume(v: number) {
    prefs.setBgmVolume(v);
    audioRef.current?.setVolume(v);
  }

  function handleSelectBgmTrack(url: string) {
    prefs.setBgmTrackUrl(url);
    audioRef.current?.setTrack(url);
  }
  return {
    muted,
    handleToggleBgm,
    handleChangeBgmVolume,
    handleSelectBgmTrack,
  };
}
