import { locationAliases } from "./oregairu-backgrounds.ts";
import type { WebWorld } from "../web/world.ts";
import type { OfflineStageScript } from "../web/offline-stage.ts";
import { buildChibaMapPayload } from "./chiba-map.ts";
import {
  alignCast,compileWspCharacterProfile,
  buildOpeningDatesFromWsp,
  fillOregairuOpeningDefaults,
  offlineOregairuClub,
  openingLife,openingArc,
  OREGAIRU_CLUB_MEMBERS,
  OREGAIRU_OPENING_DATES,
} from "./oregairu-club.ts";

const TEA = "茶|点心|蛋糕|吃";
const REQUEST = "帮忙|委托|麻烦|问题|咨询";
const PRAISE = "夸|厉害|漂亮|可爱|谢谢|感谢";
const ANNOYED = "笨|傻|生气|讨厌|无聊";

/** Authored offline hybrid replies for the Service Club stage (no model). */
export const OREGAIRU_OFFLINE_STAGE: OfflineStageScript = {
  cast: [{
    actor: "雪之下雪乃",
    lines: [
      { when: TEA, reply: '<reply><action>合上书页，指尖轻点茶杯边缘。</action><dialogue>红茶已经泡好了，趁热喝吧。</dialogue><action>眼角微微柔和下来。</action><dialogue>……别把饼干屑掉在桌上。</dialogue><state>{"emotion":{"text":"温和"}}</state></reply>' },
      { when: REQUEST, reply: '<reply><action>放下书本，抬起视线冷静地审视着你。</action><dialogue>如果是正经的委托，就把前因后果说清楚。</dialogue><dialogue>侍奉部只提供协助，不会替你包办一切。</dialogue><state>{"emotion":{"text":"认真"}}</state></reply>' },
      { when: PRAISE, reply: '<reply><action>微微偏过头，耳尖泛起一丝不易察觉的红晕。</action><dialogue>……这种没营养的客套话就免了吧。</dialogue><state>{"emotion":{"text":"傲娇"}}</state></reply>' },
      { when: ANNOYED, reply: '<reply><action>微微蹙眉，露出略带嫌弃的半月眼。</action><dialogue>你特意来部室，就是为了发表这种无意义的感言吗？</dialogue><state>{"emotion":{"text":"无奈"}}</state></reply>' },
      { reply: '<reply><action>轻轻翻过一页书，抬眸看了你一眼。</action><dialogue>如果只是来闲聊的话，麻烦先把椅子放回原位。</dialogue><state>{"emotion":{"text":"平静"}}</state></reply>' },
    ],
  }],
  fallback: [
    { when: TEA, reply: '<reply><action>眼睛一亮，开心地端起茶壶。</action><dialogue>呀哈喽！我刚烤好的曲奇也带过来了哦！</dialogue><action>笑着把点心盘往前推了推。</action><dialogue>快尝尝看味道怎么样？</dialogue><state>{"emotion":{"text":"开心"}}</state></reply>' },
    { when: REQUEST, reply: '<reply><action>身子微微前倾，露出关切的表情。</action><dialogue>诶，发生什么事了吗？</dialogue><dialogue>没关系，大家一起想办法吧！</dialogue><state>{"emotion":{"text":"担忧"}}</state></reply>' },
    { when: PRAISE, reply: '<reply><action>脸颊一下子红了起来，双手轻轻摆动。</action><dialogue>诶嘿嘿……突然这么说我会不好意思的啦！</dialogue><state>{"emotion":{"text":"害羞"}}</state></reply>' },
    { when: ANNOYED, reply: '<reply><action>鼓起脸颊，有些不满地看向你。</action><dialogue>唔——怎么可以这么说嘛！</dialogue><state>{"emotion":{"text":"鼓嘴"}}</state></reply>' },
    { reply: '<reply><action>元气满满地挥了挥手，笑眯眯地迎了上来。</action><dialogue>呀哈喽！你来得正好，我刚泡好红茶哦！</dialogue><state>{"emotion":{"text":"微笑"}}</state></reply>' },
  ],
};

/** Web bridge descriptor for the Oregairu Service Club world. */
export const oregairuWebWorld: WebWorld = {
  locationAliases,
  alignCast,openingArc,
  actorReference:(pack,id,at,query)=>compileWspCharacterProfile(pack,id,"",at,query),
  openingLife,
  wspPackageId: "oregairu",
  offlineProfile: pack => offlineOregairuClub(pack),
  openingDates: pack => (pack ? buildOpeningDatesFromWsp(pack) : OREGAIRU_OPENING_DATES),
  fillOpeningDefaults: fillOregairuOpeningDefaults,
  // Service Club members start with the other club members in their LINE contacts.
  initialContacts: (answers, known) =>
    answers.relation === "member" ? OREGAIRU_CLUB_MEMBERS.filter(a => known.includes(a)) : [],
  // Everyone except the club president uses the cheerful offline phone variant.
  expressiveActors: contacts => contacts.filter(a => a !== OREGAIRU_CLUB_MEMBERS[0]),
  relationLabels: { member: "侍奉部成员", visitor: "来访委托人" },
  saveLabels: { initial: "侍奉部初始进度", recovered: "侍奉部新进度" },
  offlineStage: OREGAIRU_OFFLINE_STAGE,
  spriteAlias: (actorId, answers) => {
    if (actorId !== "比企谷八幡") return actorId;
    const raw = `${answers?.["extra-settings"] ?? ""}\n${answers?.["opening-settings"] ?? ""}`;
    const isFemale =
      /(?:比企谷|八幡).{0,12}(?:女生|女性|女孩|少女|娘化|女体化|性转|变女)/u.test(raw) ||
      /(?:娘化|性转).{0,12}(?:比企谷|八幡)/u.test(raw);
    return isFemale ? "比企谷八幡（娘化）" : actorId;
  },
  map: { defaultDate: "2016-05-16", build: buildChibaMapPayload },
};
