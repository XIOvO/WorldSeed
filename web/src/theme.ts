export type UiTheme = "cloud" | "tea";

export interface SpeakerMeta {
  family: string;
  given: string;
  subtitle: string;
  watermark: string;
}

const SPEAKER_META: Record<string, SpeakerMeta> = {
  雪之下雪乃: {
    family: "雪之下",
    given: "雪乃",
    subtitle: "YUKINO YUKINOSHITA",
    watermark: "Y",
  },
  由比滨结衣: {
    family: "由比滨",
    given: "结衣",
    subtitle: "YUI YUIGAHAMA",
    watermark: "Y",
  },
};

export const WEEKDAY_ZH = ["日", "一", "二", "三", "四", "五", "六"];

export const TIME_ZH: Record<"day" | "sunset" | "night", string> = {
  day: "午后",
  sunset: "黄昏",
  night: "夜晚",
};

export function getSpeakerMeta(speaker: string | null | undefined, playerName: string): SpeakerMeta | null {
  if (speaker === undefined) return null;
  if (speaker === null) {
    const clean = playerName.trim() || "我";
    return { family: clean, given: "", subtitle: "", watermark: clean[0] ?? "" };
  }
  const known = SPEAKER_META[speaker];
  if (known) return known;
  return { family: speaker, given: "", subtitle: "", watermark: speaker[0] ?? "" };
}

export function formatShortDate(date: string): string {
  const parts = date.split("-");
  if (parts.length === 3) return `${Number(parts[1])}月${Number(parts[2])}日`;
  return date;
}

export function splitClockTime(time: string): string {
  const parts = time.split(":");
  if (parts.length >= 2) return `${parts[0]}:${parts[1]}`;
  return time;
}
