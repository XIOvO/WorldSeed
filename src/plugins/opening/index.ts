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

function parseConfig(config: Json, navigation: OpeningNavigationV1 | undefined, relationships: boolean, profile: boolean) {
  const optional = new Set<string>(), hidden = new Set<string>();
  const multiline = new Set<string>();
  const actorNotes = new Map<string,string>();
  const reviewOnly = new Set<string>();
  const shared = new Map<string,string>();
  const source = record(config);
  const fields: OpeningField[] = [];
  const limit = profile ? 32 : source.reviewLocation === true ? 48 : 16;
  for (const raw of list(source.fields, limit, 1)) {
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
      if ((profile || source.reviewLocation === true) && field.optional === true) optional.add(key);
      if (profile) {
        if (field.private === true) hidden.add(key);
        if (field.sharedWith !== undefined) shared.set(key,text(field.sharedWith,160));
      }
      if (field.reviewOnly === true) {
        reviewOnly.add(key);
        if (field.knownBy !== undefined) {
          const actor = text(field.knownBy,160);
          if(actorNotes.has(actor)) invalid();
          actorNotes.set(actor,key);
        }
        optional.add(key);
        hidden.add(key);
      }
      if (field.multiline === true) multiline.add(key);
      const maxLength = Number(field.maxLength);
      if (field.kind !== "text" || field.maxLength !== maxLength || !Number.isInteger(maxLength) || maxLength < 1 || maxLength > (hidden.has(key) ? 6000 : field.multiline === true ? 4000 : 300)) invalid();
      fields.push({ ...base, kind: "text", maxLength });
    }
  }
  const actors = new Set(list(source.actors, 128).map(actor => text(actor, 160)));
  for(const actor of actorNotes.keys()) if(!actors.has(actor)) invalid();
  const personal = new Set(fields.map(field => field.id));
  function keysFor(input: unknown, actor: string) {
    const keys = list(input ?? [], 16).map(id);
    if (new Set(keys).size !== keys.length || keys.some(key => !personal.has(key) || hidden.has(key) ||
        (shared.has(key) && shared.get(key)!==actor))) invalid();
    return keys;
  }
  const starts = list(source.starts, 128, 1).map(raw => {
    const start = record(raw), location = text(start.location, 160);
    if (navigation && !navigation.hasLocation(location)) invalid();
    const grants = list(start.grants ?? [], 32).map(rawGrant => {
      const grant = record(rawGrant);
      const actor = text(grant.actor, 160);
      if (!actors.has(actor)) invalid();
      return { actor, keys: keysFor(grant.fields, actor), text: text(grant.text, 600) };
    });
    return { when: conditions(start.when, fields), location, grants };
  });
  // Independent choices avoid enumerating every combination of relationships as a start.
  // Neither ordinary grants nor relation options can reference another relationship field.
  type Grant = { text: string; keys: string[] };
  const ties = new Map<string, { key: string; byOption: Map<string, Grant> }>();
  if (relationships) {
    for (const raw of list(source.relationships, limit - fields.length, 1)) {
      const row = record(raw), actor = text(row.actor, 160), key = id(row.id);
      if (!actors.has(actor) || ties.has(actor) || fields.some(f => f.id === key)) invalid();
      const byOption = new Map<string, Grant>();
      const options = list(row.options, 32, 1).map(rawOption => {
        const option = record(rawOption), value = id(option.id);
        if (byOption.has(value)) invalid();
        const keys = keysFor(option.fields, actor);
        const fact = profile && option.fact === null ? "" : text(option.fact, 600);
        if (!fact && keys.length) invalid();
        byOption.set(value, { text: fact, keys });
        return { id: value, label: text(option.label, 120) };
      });
      ties.set(actor, { key, byOption });
      fields.push({ id: key, kind: "choice", label: text(row.label, 120), options });
    }
  }
  // Later questions may depend only on earlier choices. Omission preserves uncertainty.
  const disclosures = new Map<string, {actor:string; fact:string}>();
  if (profile) {
    for (const raw of list(source.questions ?? [], limit - fields.length)) {
      const row = record(raw), key = id(row.id);
      if (fields.some(f=>f.id===key)) invalid();
      const visibleWhen = conditions(row.when,fields);
      if (row.grant !== undefined) {
        const grant = record(row.grant), actor = text(grant.actor,160);
        const tie = ties.get(actor);
        // Only extend an existing, explicitly selected relationship for this recipient.
        if (!tie || !tie.byOption.get(visibleWhen[tie.key])?.keys.length) invalid();
        disclosures.set(key,{actor,fact:text(grant.fact,200)});
      }
      fields.push({id:key,label:text(row.label,120),kind:"choice",visibleWhen,
        options:[{id:"yes",label:"是"},{id:"no",label:"否"}]});
      optional.add(key);
    }
  }
  const form = { title: text(source.title, 120), fields } satisfies OpeningForm;
  const publicForm = { ...form, fields: fields.filter(f => !reviewOnly.has(f.id)) };
  for (const [key, actor] of shared) {
    const tie = ties.get(actor);
    if (!tie || ![...tie.byOption.values()].some(option=>option.keys.includes(key))) invalid();
  }
  function startFor(answers: OpeningAnswers) {
    const eligible = source.reviewLocation === true
      ? starts.filter(start => start.location === (answers["opening-location"] ?? starts[0].location))
      : starts.filter(start => matches(answers, start.when));
    if (eligible.length !== 1) throw Error(eligible.length ? "opening_start_ambiguous" : "opening_start_unavailable");
    return eligible[0];
  }
  function project(answers: OpeningAnswers, actorId: string) {
    const render = (grant: {text: string; keys: string[]}, grantId: string) => {
      const fields = grant.keys.flatMap(key => {
        if (!Object.hasOwn(answers, key)) return [];
        const field = form.fields.find(field => field.id === key)!;
        const value = answers[key];
        return [{ field: field.label, value: field.kind === "choice" ? field.options.find(option => option.id === value)!.label : value }];
      });
      return { id: grantId, fact: grant.text, fields };
    };
    const rows = startFor(answers).grants.flatMap((grant, index) =>
      grant.actor === actorId ? [render(grant, "opening-" + index)] : []);
    const note = actorNotes.get(actorId);
    if(note && answers[note]) rows.unshift(render({
      text: "你在故事开始前就知道的关系、共同经历与个人印象。只代表你的视角，未提及的私事未知。",
      keys: ["family-name","given-name",note].filter(key=>personal.has(key)),
    },"opening-known"));
    const tie = ties.get(actorId);
    if (tie) {
      const grant = tie.byOption.get(answers[tie.key]) ?? invalid();
      if (grant.text) {
        // First activation uses the relationship as its single player-view source.
        const facts = [grant.text];
        for (const [key, disclosure] of disclosures) {
          if (disclosure.actor===actorId && answers[key]==="yes") facts.push(disclosure.fact);
        }
        rows.unshift(render({...grant,text:facts.join(" ")}, "opening-relationship"));
      }
    }
    return rows;
  }
  function validate(value: unknown) {
    const answers = readAnswers(form, value, optional, hidden, multiline);
    for (const [key, actor] of shared) {
      const tie = ties.get(actor)!;
      if (Object.hasOwn(answers,key) && !tie.byOption.get(answers[tie.key])!.keys.includes(key))
        throw Error("opening_unshared_detail");
    }
    return {answers,location:startFor(answers).location};
  }
  return {form:publicForm, validate, project};
}

/** Trusted application preview. Use only after the live opening has checked the start location. */
export function reviewProfile(config:Json, answers:OpeningAnswers) {
  const parsed = parseConfig(config, undefined, true, true);
  const checked = parsed.validate(answers);
  const actors = list(record(config).actors,128).map(actor=>text(actor,160));
  return actors.map(actor=>({actor, grants:parsed.project(checked.answers, actor)}));
}

function readAnswers(form: OpeningForm, value: unknown, optional:Set<string>, hidden:Set<string>, multiline:Set<string>): OpeningAnswers {
  const fail = (): never => { throw Error("opening_answers_invalid"); };
  const input = record(value, fail), pairs: [string, string][] = [];
  const answers = Object.create(null) as OpeningAnswers;
  for (const field of form.fields) {
    if (field.visibleWhen && !matches(answers, field.visibleWhen)) continue;
    if (optional.has(field.id) && !Object.hasOwn(input,field.id)) continue;
    const raw = input[field.id];
    if (!Object.hasOwn(input, field.id) || typeof raw !== "string") return fail();
    const privateField = hidden.has(field.id);
    const paragraphs = multiline.has(field.id);
    const value = privateField ? raw : paragraphs ? raw.trim().replace(/\r\n?/gu, "\n") : raw.trim();
    if (field.kind === "choice" ? !field.options.some(option => option.id === value)
      : !value.trim() || value.length > field.maxLength ||
        /[\u0000-\u001f\u007f]/u.test(privateField || paragraphs ? value.replace(/[\r\n]/gu,"") : value)) return fail();
    answers[field.id] = value;
    pairs.push([field.id, value]);
  }
  if (Object.keys(input).length !== pairs.length) return fail();
  return Object.fromEntries(pairs);
}

function createOpening(exposeGrants: boolean, relationships = false, profile = false): PluginModule {
  return {
    id: "world-opening", version: profile ? "1.3.0" : relationships ? "1.2.0" : exposeGrants ? "1.1.0" : "1.0.0",
    inject: [DOMAIN_REGISTRY, PREPARED_REGISTRY, OPENING_NAVIGATION_V1, WORLD_CLOCK_V1],
    provides: [OPENING_V1, OPENING_CONTEXT_V1, ...(exposeGrants ? [OPENING_GRANTS_V1] : [])],
    apply(ctx, config) {
      const navigation = ctx.get(OPENING_NAVIGATION_V1) as OpeningNavigationV1;
      const clock = ctx.get(WORLD_CLOCK_V1) as WorldClockV1;
      const { form, validate: preview, project } = parseConfig(config, navigation, relationships, profile);

      const domain = domainRegistry(ctx).register({
        namespace: "opening", initial: null, commands: {},
        reducers: { "opening.confirmed": (_current, payload) => payload },
      });
      ctx.effect(() => domain.dispose);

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
          return project(opening.answers, actorId);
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
export const worldOpeningWithRelationships = createOpening(true, true);
export const worldOpeningWithProfile = createOpening(true, true, true);
