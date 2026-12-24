import { STICKERS, type StickerDef } from "../worlds/current.ts";
const STICKER_MAP = new Map(STICKERS.map(s => [s.id, s]));

export function parseStickerToken(text: string,label?:string): StickerDef | null {
  const match = /^\[sticker:([a-z0-9_]+)\]$/i.exec(text.trim());
  if (!match) return null;
  const id=match[1];
  if (/^usr_[0-9a-f]{28}$/.test(id))return {id,label:label??"自定义贴图",caption:label??"自定义贴图",src:"/api/stickers/image/"+id};
  return STICKER_MAP.get(id) ?? null;
}

export function formatMessagePreview(text: string,label?:string): string {
  const sticker = parseStickerToken(text,label);
  return sticker ? `[贴图] ${sticker.label}` : text;
}

