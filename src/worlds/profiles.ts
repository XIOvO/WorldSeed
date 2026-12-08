import type { WorldProfile } from "../sdk/index.ts";
import { navigation } from "../plugins/navigation/index.ts";
import { dialogue } from "../plugins/dialogue/index.ts";

export const campus: WorldProfile = { id: "campus", plugins: [
  { module: navigation, config: { start: "教室", locations: { "教室": ["图书馆"], "图书馆": ["教室"] } } },
  { module: dialogue, config: { characters: { "同桌": { location: "教室", reply: "放学后一起去图书馆吧。" }, "管理员": { location: "图书馆", reply: "欢迎，想找什么书？" } } } },
] };
export const village: WorldProfile = { id: "village", plugins: [
  { module: navigation, config: { start: "广场", locations: { "广场": ["旅馆"], "旅馆": ["广场"] } } },
  { module: dialogue, config: { characters: { "商人": { location: "广场", reply: "旅人，今天的货物已经到了。" }, "旅馆老板": { location: "旅馆", reply: "欢迎休息，房间已经准备好了。" } } } },
] };
