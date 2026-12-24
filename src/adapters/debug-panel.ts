import type { PlayerWorld } from "./web-projection.ts";
import type { ModelObservation } from "./model-access.ts";
import {estimateText} from "./prompt-layout.ts";
import { CHARACTER_STATE_SOURCE } from "../sdk/services/character-state.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../sdk/services/world-clock.ts";
import { LOCATION_V1, type LocationV1 } from "../sdk/services/location.ts";
import type { ContextSourceV1 } from "../sdk/services/context.ts";
import { EVIDENCE_V2, type EventEvidenceV2 } from "../sdk/services/evidence-events.ts";
import { DAILY_MEMORY_V3, COGNITION_CHECK_V4, type EventDailyMemory, type EventCognitionCheck } from "../sdk/services/event-consumers.ts";
import { DIALOGUE_V1, type DialogueV1 } from "../sdk/services/dialogue.ts";

const secret = /^(?:api[_-]?key|authorization|cookie|x-api-key|password|secret|(?:access[_-]?|refresh[_-]?)token)$/i;
function clean(text: string) {
  return text.replace(/(bearer\s+|sk-)[\w./+=-]+/gi, "$1[隐藏]")
    .replace(/((?:api[_-]?key|authorization|cookie|password|secret|token)[\\"' ]*[:=]\s*[\\"' ]*)[^\s"',}\\&]+/gi, "$1[隐藏]")
    .replace(/https?:\/\/[^/\s]+:[^/\s@]+@/gi, "https://[隐藏]@");
}
function safe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key,v) =>
    secret.test(key) ? "[隐藏]" : typeof v === "string" ? clean(v) : v));
}
function preview(value: unknown, limit = 65536) {
  const text = typeof value === "string" ? clean(value) : JSON.stringify(safe(value), null, 2);
  return text.length > limit ? text.slice(0, limit) + "\n…（已截断）" : text;
}

// Only parse complete context records emitted to the transport, never run retrieval again.
function recalled(prompt: string, actor?: string) {
  const records: unknown[] = [];
  for (const line of prompt.split("\n")) {
    try {
      const item = JSON.parse(line);
      if (item.source !== "world.context-source.recall.v1" || typeof item.text !== "string" ||
          item.audience?.kind !== "actor" || item.audience.actorId !== actor) continue;
      const {id, revision, source, audience} = item;
      records.push({id, revision, source, audience, fragment: JSON.parse(item.text)});
    } catch { /* non-context text */ }
  }
  return records;
}
type Rule = {actor: string; input: unknown; output?: unknown; error?: string; ms: number};
export function createTrace(onRecord?: (entry: ModelObservation | Rule) => void) {
  const rows: ReturnType<typeof format>[] = [];
  let serial = 0;
  function format(entry: ModelObservation | Rule) {
    const pi = "mode" in entry ? entry : undefined;
    return safe({
      id: ++serial, at: new Date().toISOString(), actor: entry.actor, mode: pi?.mode ?? "rule",
      task: pi?.task ?? "decision", ms: Math.round(entry.ms * 10) / 10, error: entry.error,
      model: pi?.model, provider: pi?.providerId, usage: pi?.usage, estimate: pi?.estimate,
      system: pi ? preview(pi.system) : undefined, input: preview(entry.input),
      messages:pi?.messages?.map(m=>{
        const content=typeof m.content==="string"?m.content:JSON.stringify(m.content);
        return {role:m.role,content:preview(content),tokens:estimateText(content)};
      }),
      output: entry.output === undefined ? undefined : preview(entry.output),
      parts: undefined as readonly {type:string;text:string}[]|undefined,
      recall: pi?.task === "character" ? (pi.recall ?? recalled(pi.input, pi.actor)).slice(0,100) : [],
    });
  }
  return {
    observe(entry: ModelObservation | Rule) {
      try { onRecord?.(entry); } catch { /* optional diagnostics */ }
      rows.unshift(format(entry));
      if (rows.length > 100) rows.pop();
    },
    // Only for the serial, single-provider offline demo.
    attachDemoParts(actor:string, parts:readonly {type:string;text:string}[]) {
      const row=rows[0];
      if (row?.actor===actor && row.mode==="offline" && row.task==="character") row.parts=safe(parts);
    },
    list: () => rows.slice(),
  };
}

export function inspectWorld(host: PlayerWorld["host"], trace: ReturnType<typeof createTrace>,
  roster: readonly string[], save: number | null, requested?: string, openingRequired = false) {
  const clock = host.service<WorldClockV1>(WORLD_CLOCK_V1)?.view();
  const location = host.service<LocationV1>(LOCATION_V1)?.view().location ?? "";
  const present = openingRequired ? [] : host.service<DialogueV1>(DIALOGUE_V1)?.available() ?? [];
  const history = host.history();
  const check = host.service<EventCognitionCheck>(COGNITION_CHECK_V4);
  const actors = [...new Set([...roster, ...present, ...check?.actors() ?? []])];
  const actor = requested && actors.includes(requested) ? requested : actors[0];
  const issues: string[] = [];
  function read<T>(name: string, fn: () => T | undefined) {
    try { return fn() ?? null; } catch { issues.push(name); return null; }
  }
  function fragments(name: string) {
    return read(name, () => host.service<ContextSourceV1>(name)?.read({
      scope: "actor", actorId: actor, visibleCharacterIds: [actor], location, playerText: "",
    }).filter(x => x.audience.kind === "actor" && x.audience.actorId === actor));
  }
  const cif = actor ? fragments("world.context-source.cognition.v1") : null;
  const profile = actor ? {
    cif, state: fragments(CHARACTER_STATE_SOURCE),
    l0: read("L0", () => host.service<EventEvidenceV2>(EVIDENCE_V2)?.read(actor)?.slice(-100).reverse()),
    l1: read("L1", () => host.service<EventDailyMemory>(DAILY_MEMORY_V3)?.read(actor)?.slice(-30).reverse()),
    l2: read("L2", () => check?.read(actor)),
    l3: cif?.filter(x => x.stability === "stable") ?? null,
  } : null;
  return { ...safe({clock, location, openingRequired, present, actors, actor, save, profile, issues,
    total:history.length, events:history.slice(-100).reverse().map(e => ({
      sequence:e.sequence, type:e.type, payload:preview(e.payload, 12000),
    }))}), calls:trace.list() };
}
