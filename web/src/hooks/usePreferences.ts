import { useCallback, useState } from "react";
import type { FontStyle, TextSpeed } from "../components/SettingsPanel.tsx";
import type { UiTheme } from "../theme.ts";

function readStorage<T>(key: string, fallback: T, parse: (raw: string) => T | null): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = parse(raw);
    return parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

export function usePreferences() {
  const [uiTheme, setUiThemeState] = useState<UiTheme>(() =>
    readStorage("ws.theme", "cloud", raw => (raw === "cloud" || raw === "tea" ? raw : null)),
  );
  const [fontStyle, setFontStyleState] = useState<FontStyle>(() =>
    readStorage("ws.fontStyle", "xiaowei", raw =>
      raw === "xiaowei" || raw === "wenkai" || raw === "shippori" || raw === "maru" || raw === "sans"
        ? raw
        : raw === "serif"
          ? "shippori"
          : null,
    ),
  );
  const [hudVisible, setHudVisibleState] = useState<boolean>(() =>
    readStorage("ws.hudVisible", true, raw => (raw === "false" ? false : raw === "true" ? true : null)),
  );
  const [fontSize, setFontSizeState] = useState<number>(() =>
    readStorage("ws.fontSize", 22, raw => {
      const n = Number(raw);
      return [18, 22, 26, 30].includes(n) ? n : null;
    }),
  );
  const [textSpeed, setTextSpeedState] = useState<TextSpeed>(() =>
    readStorage("ws.textSpeed", "normal", raw =>
      raw === "slow" || raw === "normal" || raw === "fast" || raw === "instant" ? raw : null,
    ),
  );
  const [boxOpacity, setBoxOpacityState] = useState<number>(() =>
    readStorage("ws.boxOpacity", 0.92, raw => {
      const n = Number(raw);
      return n >= 0.55 && n <= 1 ? n : null;
    }),
  );
  const [autoReply, setAutoReplyState] = useState<boolean>(() =>
    readStorage("ws.autoReply", true, raw => (raw === "false" ? false : raw === "true" ? true : null)),
  );
  const [showSubtitles, setShowSubtitlesState] = useState<boolean>(() =>
    readStorage("ws.showSubtitles", true, raw => (raw === "false" ? false : raw === "true" ? true : null)),
  );
  const [bgmVolume, setBgmVolumeState] = useState<number>(() =>
    readStorage("ws.bgmVolume", 0.35, raw => {
      const n = Number(raw);
      return n >= 0 && n <= 1 ? n : null;
    }),
  );
  const [bgmTrackUrl, setBgmTrackUrlState] = useState<string | null>(() =>
    readStorage("ws.bgmTrack", null, raw => (raw ? raw : null)),
  );

  const setUiTheme = useCallback((next: UiTheme) => {
    setUiThemeState(next);
    writeStorage("ws.theme", next);
  }, []);

  const setFontStyle = useCallback((next: FontStyle) => {
    setFontStyleState(next);
    writeStorage("ws.fontStyle", next);
  }, []);

  const setFontSize = useCallback((next: number) => {
    setFontSizeState(next);
    writeStorage("ws.fontSize", String(next));
  }, []);

  const setTextSpeed = useCallback((next: TextSpeed) => {
    setTextSpeedState(next);
    writeStorage("ws.textSpeed", next);
  }, []);

  const setBoxOpacity = useCallback((next: number) => {
    setBoxOpacityState(next);
    writeStorage("ws.boxOpacity", String(next));
  }, []);

  const toggleHudVisible = useCallback(() => {
    setHudVisibleState(prev => {
      const next = !prev;
      writeStorage("ws.hudVisible", String(next));
      return next;
    });
  }, []);

  const toggleAutoReply = useCallback(() => {
    setAutoReplyState(prev => {
      const next = !prev;
      writeStorage("ws.autoReply", String(next));
      return next;
    });
  }, []);

  const toggleShowSubtitles = useCallback(() => {
    setShowSubtitlesState(prev => {
      const next = !prev;
      writeStorage("ws.showSubtitles", String(next));
      return next;
    });
  }, []);

  const setBgmVolume = useCallback((v: number) => {
    setBgmVolumeState(v);
    writeStorage("ws.bgmVolume", String(v));
  }, []);

  const setBgmTrackUrl = useCallback((url: string) => {
    setBgmTrackUrlState(url);
    writeStorage("ws.bgmTrack", url);
  }, []);

  return {
    uiTheme,
    setUiTheme,
    fontStyle,
    setFontStyle,
    hudVisible,
    toggleHudVisible,
    fontSize,
    setFontSize,
    textSpeed,
    setTextSpeed,
    boxOpacity,
    setBoxOpacity,
    autoReply,
    toggleAutoReply,
    showSubtitles,
    toggleShowSubtitles,
    bgmVolume,
    setBgmVolume,
    bgmTrackUrl,
    setBgmTrackUrl,
  };
}
