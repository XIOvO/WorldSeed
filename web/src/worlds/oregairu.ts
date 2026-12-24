export const schoolName = "千叶市立总武高中";
export const shortSchoolName = "总武高中";
export const AVATAR_URL: Record<string, string> = {
  雪之下雪乃: "/pack/chara/YUK/A/C/01.png",
  由比滨结衣: "/pack/chara/YUI/A/C/01.png",
};

export const ACTOR_STATUS: Record<string, string> = {
  雪之下雪乃: "放学后在侍奉部。",
  由比滨结衣: "呀哈喽！今天也要加油✨",
};

export interface StickerDef {
  id: string;
  label: string;
  caption: string;
  src: string;
}

export const STICKERS: StickerDef[] = [
  { id: "yui_yahallo", label: "呀哈喽！", caption: "やっはろー！", src: "/pack/chara/YUI/A/C/02.png" },
  { id: "yui_happy", label: "太好啦", caption: "やったー！", src: "/pack/chara/YUI/A/C/03.png" },
  { id: "yui_shy", label: "唔…害羞", caption: "えへへ…", src: "/pack/chara/YUI/A/C/06.png" },
  { id: "yui_surprise", label: "诶？！", caption: "えっ！？", src: "/pack/chara/YUI/A/C/05.png" },
  { id: "yukino_tea", label: "喝杯红茶", caption: "紅茶でも", src: "/pack/chara/YUK/A/C/01.png" },
  { id: "yukino_smile", label: "微笑", caption: "ふふっ", src: "/pack/chara/YUK/A/C/02.png" },
  { id: "yukino_sigh", label: "叹气…", caption: "はぁ…", src: "/pack/chara/YUK/A/C/04.png" },
  { id: "yukino_serious", label: "认真", caption: "なるほど", src: "/pack/chara/YUK/A/C/07.png" },
];

export const BUILTIN_ALBUM = [
  { id: "club", label: "侍奉部午后", url: "/pack/bg/bg02/day.png" },
  { id: "corridor", label: "放学走廊", url: "/pack/bg/bg03/day.png" },
  { id: "classroom", label: "午后教室", url: "/pack/bg/bg04/day.png" },
];


export const brandLogo = "/extracted/custom/oregairu-logo.png?v=2";
export const worldPresets = [
  {
    id: "oregairu-rp",
    label: "春物细腻演出",
    tip: "自然口吻、保留角色口癖与轻微防复读",
    builtin: true,
    patch: { temperature: 0.78, topP: 0.92, frequencyPenalty: 0.15, presencePenalty: 0.1, maxTokens: 2048, timeoutMs: 45000 },
  },
];

type Point = [number, number];
export const mapSettings = {
  campusId: "sobu-high",
  campus: [35.6229, 140.0686] as Point,
  rooms: ["侍奉部部室", "走廊", "教室"],
  center: [35.626, 140.078] as Point,
  bounds: [[35.42, 139.50], [35.86, 140.35]] as [Point, Point],
  region: "千叶・东京",
  shortNamePrefix: /^千叶市立|^JR /,
  extraArea: {
    label: "东京",
    center: [35.662, 139.795] as Point,
    matches: (location: { area: string; id: string }) =>
      location.area === "tokyo" || location.id === "disney-resort",
  },
};
