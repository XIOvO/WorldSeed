import { object, type Json } from "../../sdk/index.ts";
import type {
  ActivationMaterial, ActivationMaterialsV1, CharacterInitializationBrief,
} from "../../sdk/services/character-activation.ts";
import { parseStoryTime } from "../../sdk/services/story.ts";
import { parseActors, type Actor, type Entry } from "./index.ts";

const invalid = (): never => { throw Error("cif_initialization_invalid"); };
const validId = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(value);
function readIds(raw: Json | undefined, max: number, min = 0): string[] {
  if (!Array.isArray(raw) || raw.length < min || raw.length > max || !raw.every(validId) || new Set(raw).size !== raw.length) return invalid();
  return raw;
}

export function activationBrief(base: Actor, provider: ActivationMaterialsV1): CharacterInitializationBrief {
  const { at, materials } = provider.read(base.actorId);
  const point = parseStoryTime(at);
  if (!Array.isArray(materials) || materials.length > 48 || new Set(materials.map(item => item.id)).size !== materials.length ||
      materials.some((item: ActivationMaterial) => !validId(item.id) || !["opening", "fact", "interpretation"].includes(item.kind) ||
        typeof item.text !== "string" || !item.text.trim() || item.text.length > 2000 ||
        ((item.kind === "fact" || item.kind === "opening") && !item.occurredAt) ||
        (item.occurredAt !== undefined && parseStoryTime(item.occurredAt) > point))) invalid();
  return { actorId: base.actorId, at, baseline: base.entries.map(({ id, kind, text }) => ({ id, kind, text })), materials };
}

export function initializedActor(base: Actor, brief: CharacterInitializationBrief, proposal: Json): Actor {
  const draft = object(proposal);
  if (Object.keys(draft).length !== 2 || !Object.hasOwn(draft, "selectedIds") || !Object.hasOwn(draft, "playerView")) invalid();
  const materials = new Map(brief.materials.map(item => [item.id, item]));
  const selected = readIds(draft.selectedIds, 24).map(id => materials.get(id) ?? invalid());
  const openingIds = new Set(selected.filter(item => item.kind === "opening").map(item => item.id));
  const ref = (id: string) => `initial-${id}`;
  const sources: Actor["sources"] = [...base.sources, ...selected.map(item => ({ id: ref(item.id), kind: "prior-setting" as const }))];
  let entries: Entry[] = [...base.entries];
  if (draft.playerView !== null) {
    const view = object(draft.playerView), text = view.text;
    if (Object.keys(view).length !== 2 || typeof text !== "string" || !text.trim() || text.length > 500) return invalid();
    const ids = readIds(view.sourceIds, 8, 1);
    if (ids.some(id => !openingIds.has(id))) invalid();
    const social = entries.find(entry => entry.kind === "social" && entry.targetId === "player");
    if (!social) return invalid();
    entries = entries.map(entry => entry === social ? { ...social, text: text.trim(), sourceIds: ids.map(ref) } : entry);
  }
  for (const item of selected) {
    const common = { id: ref(item.id), text: item.text, version: 1, sourceIds: [ref(item.id)] };
    if (item.kind === "interpretation") entries.push({ ...common, kind: "belief" });
    else entries.push({ ...common, kind: "epistemic", status: "accepted", confidence: 1, opposingSourceIds: [] });
  }
  return parseActors([{ actorId: base.actorId, sources, entries }])[0];
}
