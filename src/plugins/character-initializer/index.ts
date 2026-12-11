import { object, string, type PluginModule } from "../../sdk/index.ts";
import {
  ACTIVATION_MATERIALS_V1, CHARACTER_INITIALIZER_V1, OPENING_GRANTS_V1,
  type ActivationMaterial, type ActivationMaterialsV1, type CharacterInitializerV1, type OpeningGrantsV1,
} from "../../sdk/services/character-activation.ts";
import { OPENING_V1, type OpeningV1 } from "../../sdk/services/opening.ts";
import { parseStoryTime, type StoryFactsServiceName, type StoryFactsV1 } from "../../sdk/services/story.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";

type Lore = {
  actorId: string;
  id: string;
  kind: "fact" | "interpretation";
  text: string;
  availableFrom: number;
  ref?: { service: StoryFactsServiceName; id: string };
};

const invalid = (): never => { throw Error("character_activation_material_invalid"); };

/** Authored library rows have explicit audiences and time gates. */
export function characterActivationMaterials(factServices: readonly StoryFactsServiceName[] = []): PluginModule {
  const names = [...factServices];
  if (new Set(names).size !== names.length || names.length > 16 ||
      names.some(name => !/^world\.story-facts\.[a-z][a-z0-9-]*\.v1$/.test(name))) invalid();
  return {
    id: "character-activation-materials", version: "1.0.0",
    inject: [OPENING_V1, OPENING_GRANTS_V1, WORLD_CLOCK_V1, ...names], provides: [ACTIVATION_MATERIALS_V1],
    apply(ctx, config) {
      const opening = ctx.get(OPENING_V1) as OpeningV1;
      const grants = ctx.get(OPENING_GRANTS_V1) as OpeningGrantsV1;
      const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
      const sources = new Map(names.map(name => [name, ctx.get(name) as StoryFactsV1]));
      const { rows } = object(config);
      if (!Array.isArray(rows) || rows.length > 512) return invalid();
      const actors = new Map<string, Lore[]>();
      for (const raw of rows) {
        const row = object(raw);
        if (Object.keys(row).some(key => !["actorId", "id", "kind", "text", "availableFrom", "ref"].includes(key))) invalid();
        const actorId = string(row.actorId), id = string(row.id), text = string(row.text);
        const kind = row.kind;
        if (!actorId.trim() || actorId.length > 160 || !/^[a-z][a-z0-9-]{0,47}$/.test(id) || !text.trim() || text.length > 600 ||
            (kind !== "fact" && kind !== "interpretation")) return invalid();
        const availableFrom = parseStoryTime(string(row.availableFrom));
        let ref: Lore["ref"];
        if (row.ref !== undefined) {
          const value = object(row.ref), service = string(value.service) as StoryFactsServiceName;
          if (!sources.has(service)) invalid();
          ref = { service, id: string(value.id) };
        }
        if (kind === "fact" && !ref) invalid();
        const notes = actors.get(actorId) ?? [];
        if (notes.length >= 16 || notes.some(note => note.id === id)) invalid();
        notes.push({ actorId, id, kind, text, availableFrom, ref });
        actors.set(actorId, notes);
      }
      ctx.provide(ACTIVATION_MATERIALS_V1, {
        read(actorId) {
          const start = opening.current();
          if (!start) throw Error("opening_required");
          const { date, time } = clock.view();
          const at = `${date}T${time}`, point = parseStoryTime(at), openedAt = `${start.date}T${start.time}`;
          if (point < parseStoryTime(openedAt)) invalid();
          const materials: ActivationMaterial[] = grants.read(actorId).map(grant => ({
            id: grant.id, kind: "opening", occurredAt: openedAt,
            text: [grant.fact, ...grant.fields.map(field => `${field.field}=${field.value}`)].join(" "),
          }));
          for (const note of actors.get(actorId) ?? []) {
            if (point < note.availableFrom) continue;
            const occurredAt = note.ref ? sources.get(note.ref.service)!.occurredAt(note.ref.id) : null;
            if (note.ref && (occurredAt === null || parseStoryTime(occurredAt) > point)) continue;
            materials.push({ id: `lore-${note.id}`, kind: note.kind, text: note.text, ...(occurredAt === null ? {} : { occurredAt }) });
          }
          return { at, materials };
        },
      } satisfies ActivationMaterialsV1);
    },
  };
}

export const ruleCharacterInitializer: PluginModule = {
  id: "character-initializer-rule", version: "1.0.0", inject: [], provides: [CHARACTER_INITIALIZER_V1],
  apply(ctx) {
    ctx.provide(CHARACTER_INITIALIZER_V1, {
      async generate(brief, signal) {
        signal?.throwIfAborted();
        const opening = brief.materials.filter(item => item.kind === "opening");
        return {
          selectedIds: brief.materials.slice(0, 24).map(item => item.id),
          playerView: opening.length ? {
            text: opening[0].text,
            sourceIds: [opening[0].id],
          } : null,
        };
      },
    } satisfies CharacterInitializerV1);
  },
};
