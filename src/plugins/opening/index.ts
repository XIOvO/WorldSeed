import { DOMAIN_REGISTRY, domainRegistry, type Json, type PluginModule } from "../../sdk/index.ts";
import { OPENING_GRANTS_V1, type OpeningGrantsV1 } from "../../sdk/services/character-activation.ts";
import type { ContextSourceV1 } from "../../sdk/services/context.ts";
import {
  OPENING_CONFIRM, OPENING_CONTEXT_V1, OPENING_NAVIGATION_V1, OPENING_V1,
  type OpeningAnswers, type OpeningField, type OpeningForm, type OpeningNavigationV1, type OpeningRecord, type OpeningV1,
} from "../../sdk/services/opening.ts";
import { PREPARED_REGISTRY, type PreparedRegistry } from "../../sdk/services/prepared.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../../sdk/services/world-clock.ts";

function invalid(): never { throw Error("opening_config_invalid"); }
function record(value: unknown, fail = invalid): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fail();
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) return invalid();
  return value;
}

function list(value: unknown, max: number, min = 0): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) return invalid();
  return value;
}

function id(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(value) || value === "constructor") return invalid();
  return value;
}

function conditions(value: unknown, fields: readonly OpeningField[]): OpeningAnswers {
  return Object.fromEntries(Object.entries(record(value)).map(([key, option]) => {
    const field = fields.find(row => row.id === key);
    if (field?.kind !== "choice" || !field.options.some(row => row.id === option)) return invalid();
    return [key, option as string];
  }));
}

function matches(answers: OpeningAnswers, when: OpeningAnswers): boolean {
  return Object.entries(when).every(([key, value]) => Object.hasOwn(answers, key) && answers[key] === value);
}

function parseConfig(config: Json, navigation: OpeningNavigationV1) {
  const source = record(config);
  const fields: OpeningField[] = [];
  for (const raw of list(source.fields, 16, 1)) {
    const field = record(raw), key = id(field.id);
    if (fields.some(existing => existing.id === key)) invalid();
    const base = { id: key, label: text(field.label, 120),
      ...(field.visibleWhen === undefined ? {} : { visibleWhen: conditions(field.visibleWhen, fields) }) };
    if (field.kind === "choice") {
      const options = list(field.options, 32, 1).map(rawOption => {
        const option = record(rawOption);
        return { id: id(option.id), label: text(option.label, 120) };
      });
      if (new Set(options.map(option => option.id)).size !== options.length) invalid();
      fields.push({ ...base, kind: "choice", options });
    } else {
      const maxLength = Number(field.maxLength);
      if (field.kind !== "text" || field.maxLength !== maxLength || !Number.isInteger(maxLength) || maxLength < 1 || maxLength > 300) invalid();
      fields.push({ ...base, kind: "text", maxLength });
    }
  }
  const actors = new Set(list(source.actors, 128).map(actor => text(actor, 160)));
  const starts = list(source.starts, 128, 1).map(raw => {
    const start = record(raw), location = text(start.location, 160);
    if (!navigation.hasLocation(location)) invalid();
    const grants = list(start.grants ?? [], 32).map(rawGrant => {
      const grant = record(rawGrant);
      const actor = text(grant.actor, 160);
      if (!actors.has(actor)) invalid();
      const keys = list(grant.fields ?? [], 16).map(id);
      if (new Set(keys).size !== keys.length || keys.some(key => !fields.some(field => field.id === key))) invalid();
      return { actor, keys, text: text(grant.text, 600) };
    });
    return { when: conditions(start.when, fields), location, grants };
  });
  return { form: { title: text(source.title, 120), fields } satisfies OpeningForm, starts };
}

function readAnswers(form: OpeningForm, value: unknown): OpeningAnswers {
  const fail = (): never => { throw Error("opening_answers_invalid"); };
  const input = record(value, fail), pairs: [string, string][] = [];
  const answers = Object.create(null) as OpeningAnswers;
  for (const field of form.fields) {
    if (field.visibleWhen && !matches(answers, field.visibleWhen)) continue;
    const raw = input[field.id];
    if (!Object.hasOwn(input, field.id) || typeof raw !== "string") return fail();
    const value = raw.trim();
    if (field.kind === "choice" ? !field.options.some(option => option.id === value)
      : !value || value.length > field.maxLength || /[\u0000-\u001f\u007f]/u.test(value)) return fail();
    answers[field.id] = value;
    pairs.push([field.id, value]);
  }
  if (Object.keys(input).length !== pairs.length) return fail();
  return Object.fromEntries(pairs);
}

function createOpening(exposeGrants: boolean): PluginModule {
  return {
    id: "world-opening", version: exposeGrants ? "1.1.0" : "1.0.0",
    inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, OPENING_NAVIGATION_V1, WORLD_CLOCK_V1],
    provides: [OPENING_V1, OPENING_CONTEXT_V1, ...(exposeGrants ? [OPENING_GRANTS_V1] : [])],
    apply(ctx, config) {
      const navigation = ctx.get(OPENING_NAVIGATION_V1) as OpeningNavigationV1;
      const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
      const { form, starts } = parseConfig(config, navigation);
      function startFor(answers: OpeningAnswers) {
        const eligible = starts.filter(start => matches(answers, start.when));
        if (eligible.length !== 1) throw Error(eligible.length ? "opening_start_ambiguous" : "opening_start_unavailable");
        return eligible[0];
      }
      const domain = domainRegistry(ctx).register({
        namespace: "opening", initial: null, commands: {},
        reducers: { "opening.confirmed": (_current, payload) => payload },
      });
      ctx.effect(() => domain.dispose);
      const preview: OpeningV1["preview"] = value => {
        const answers = readAnswers(form, value);
        return { answers, location: startFor(answers).location };
      };
      const current = () => domain.read() as OpeningRecord | null;
      const unregister = (ctx.get(PREPARED_REGISTRY) as PreparedRegistry).register(OPENING_CONFIRM, (state, payload, candidate) => {
        if (state !== null) throw Error("opening_already_confirmed");
        const opening = preview(payload);
        if (candidate !== null || opening.location !== navigation.placedAt()) throw Error("opening_location_mismatch");
        const { date, time } = clock.view();
        return [{ type: "opening.confirmed", payload: { ...opening, date, time } }];
      });
      ctx.effect(() => unregister);
      ctx.provide(OPENING_V1, { form: () => structuredClone(form), preview, current } satisfies OpeningV1);
      const grants: OpeningGrantsV1 = {
        read(actorId) {
          const opening = current();
          if (!opening) return [];
          return startFor(opening.answers).grants.flatMap((grant, index) => {
            if (grant.actor !== actorId) return [];
            const fields = grant.keys.flatMap(key => {
              if (!Object.hasOwn(opening.answers, key)) return [];
              const field = form.fields.find(field => field.id === key)!;
              const value = opening.answers[key];
              return [{ field: field.label, value: field.kind === "choice" ? field.options.find(option => option.id === value)!.label : value }];
            });
            return [{ id: `opening-${index}`, fact: grant.text, fields }];
          });
        },
      };
      if (exposeGrants) ctx.provide(OPENING_GRANTS_V1, grants);
      ctx.provide(OPENING_CONTEXT_V1, {
        read(query) {
          if (query.scope !== "actor" || !query.visibleCharacterIds.includes(query.actorId)) return [];
          const opening = current();
          if (!opening) return [];
          return grants.read(query.actorId).map(({ id, fact, fields }) => ({
            id, revision: "1", audience: { kind: "actor" as const, actorId: query.actorId },
            stability: "stable" as const, priority: 80, required: true,
            text: JSON.stringify({ date: opening.date, time: opening.time, fact, fields }),
          }));
        },
      } satisfies ContextSourceV1);
    },
  };
}

export const worldOpening = createOpening(false);
export const worldOpeningWithGrants = createOpening(true);
