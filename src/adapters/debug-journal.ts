import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PlayerWorld } from "./web-projection.ts";
import type { ModelObservation } from "./model-access.ts";
import { WORLD_CLOCK_V1, type WorldClockV1 } from "../sdk/services/world-clock.ts";
import { LOCATION_V1, type LocationV1 } from "../sdk/services/location.ts";
import { COGNITION_CHECK_V4, type EventCognitionCheck } from "../sdk/services/event-consumers.ts";
import { CHARACTER_STATE_SOURCE } from "../sdk/services/character-state.ts";
import type { ContextSourceV1 } from "../sdk/services/context.ts";

type Level = "standard" | "detail";
type Call = Partial<Omit<ModelObservation, "input" | "output">> & {
  ms: number;
  input?: unknown;
  output?: unknown;
};
type Frame = {
  session: string;
  level: Level;
  turn: number;
  path: string;
  at: string;
  save: number | null;
  world: string;
  retrieval?: unknown[];
  calls: unknown[];
  input?: unknown;
  events?: unknown[];
  changes?: unknown[];
  expressions?:unknown[];
  maintenance?: unknown;
  error?: string;
  status?: number;
  ms?: number;
  afterSave?: number | null;
  observedSave?: number | null;
  before?: unknown;
  after?: unknown;
};
const active = new AsyncLocalStorage<Frame>();
const actions =
  /^\/api\/(?:speak(?:\/stream)?|move|wait|catch-up|action\/(?:interpret|confirm|cancel)|opening\/(?:review|preview|confirm|draft|commit)|phone\/(?:contact|group|send|social|read|plan|cancel)|new-game|saves\/(?:load|resume|checkpoint|delete))$/;
const namePattern = /^\d{13}_[a-f0-9-]{36}_\d{6,10}_[a-f0-9-]{36}\.json$/;
const maxBytes = 64 * 1024 * 1024;
const maxRecord = 2 * 1024 * 1024;
const secret =
  /^(?:.*(?:api[_-]?key|authorization|cookie|password|credential|access[_-]?token|refresh[_-]?token|secret)|headers|keys|key|token|vault)$/i;
export function redactText(text: string) {
  return text
    .replace(/(?:bearer\s+|sk-)[\w./+=-]+/gi, "[隐藏]")
    .replace(
      /((?:api[_-]?key|authorization|cookie|password|secret|(?:access[_-]?|refresh[_-]?)?token)[\\"' ]*[:=][\\"' ]*)[^\r\n]+/gi,
      "$1[隐藏]",
    )
    .replace(/https?:\/\/[^/\s]+:[^/\s@]+@/gi, "[隐藏]");
}
export function journalCandidates(kind: string, hits: readonly unknown[], actor?: string) {
  const row = active.getStore();
  if (row?.level === "detail") (row.retrieval ??= []).push({ kind, actor, hits });
}
export function journalInput(body: Record<string, unknown>) {
  const row = active.getStore();
  if (row?.level === "detail")
    row.input = Object.fromEntries(
      Object.entries(body).filter(([k]) =>
        [
          "text",
          "input",
          "answers",
          "recipients",
          "destination",
          "seconds",
          "actor",
          "thread",
          "number",
          "action",
          "title",
          "time",
          "date",
          "members",
          "id",
          "name",
          "fields",
        ].includes(k),
      ),
    );
}
export function journalFailure(code: string) {
  const row = active.getStore();
  if (row) row.error = /^[a-z0-9_]{1,80}$/.test(code) ? code : "operation_failed";
}
export function journalExpression(entry:{actor:string;requested?:string;source:string;matched?:string;reason:string}) {
  const row=active.getStore();
  if(row)(row.expressions??=[]).push(entry);
}
export function journalMaintenance(summary: unknown) {
  const row = active.getStore();
  if (row?.level === "detail") row.maintenance = summary;
}
export function journalDecision(task:string,ms:number,status:string,tokens?:number){
  active.getStore()?.calls.push({task:"jev."+task,ms:Math.round(ms),status,tokens});
}
export function journalEmbedding(model: string, ms: number, count: number, tokens?: number) {
  const row = active.getStore();
  if (row) row.calls.push({ task: "embedding", model, ms: Math.round(ms), count, tokens });
}
type Host = PlayerWorld["host"];
function state(host: Host) {
  return {
    revision: host.latestSequence(),
    clock: host.service<WorldClockV1>(WORLD_CLOCK_V1)?.view(),
    location: host.service<LocationV1>(LOCATION_V1)?.view().location,
  };
}
function cognition(host: Host, roster: readonly string[]) {
  const check = host.service<EventCognitionCheck>(COGNITION_CHECK_V4);
  const data = new Map<string, unknown>();
  for (const actorId of new Set([...roster, ...(check?.actors() ?? [])])) {
    const scope = {
      scope: "actor" as const,
      actorId,
      visibleCharacterIds: [actorId],
      location: "",
      playerText: "",
    };
    const read = (id: string) =>
      host
        .service<ContextSourceV1>(id)
        ?.read(scope)
        .filter((x) => x.audience.kind === "actor" && x.audience.actorId === actorId);
    try {
      data.set(actorId, {
        cif: read("world.context-source.cognition.v1"),
        state: read(CHARACTER_STATE_SOURCE),
        cognition: check?.read(actorId),
      });
    } catch {
      /* optional source unavailable */
    }
  }
  return data;
}
// These reads happen inside the existing exclusive save operation. They never dispatch a command.
export async function observeGame<R>(
  host: Host,
  roster: readonly string[],
  save: number | null,
  run: () => R | Promise<R>,
) {
  const row = active.getStore();
  if (!row) return run();
  row.observedSave = save;
  let before: ReturnType<typeof state> | undefined, profiles: ReturnType<typeof cognition> | undefined;
  try {
    before = state(host);
    row.before = before;
    if (row.level === "detail") profiles = cognition(host, roster);
  } catch {
    /* ignore unavailable projections */
  }
  try {
    return await run();
  } finally {
    try {
      row.after = state(host);
      if (before) {
        const events = host.historySince(before.revision);
        row.events = events.map((e) => (row.level === "detail" ? e : { sequence: e.sequence, type: e.type }));
        if (profiles && events.length) {
          row.changes = [];
          for (const [actor, after] of cognition(host, roster)) {
            const prior = profiles.get(actor);
            if (JSON.stringify(prior) !== JSON.stringify(after))
              row.changes.push({ actor, before: prior, after });
          }
        }
      }
    } catch {
      /* diagnostics must never change the result */
    }
  }
}

function counters() {
  return {
    calls: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    missingUsage: 0,
    embeddingTokens: 0,
    unpriced: 0,
    costs: {} as Record<string, number>,
  };
}
export function createJournal(dir: string, mask: (text: string) => string = (x) => x) {
  let level: Level | "off" = "off",
    paused = false,
    session = "",
    turn = 0,
    totals = counters(),
    dropped = 0,
    queued = 0;
  let tail = Promise.resolve();
  const files = async () =>
    (await readdir(dir, { withFileTypes: true }))
      .filter((f) => f.isFile() && namePattern.test(f.name))
      .map((f) => f.name)
      .sort()
      .reverse();
  const clean = (v: unknown) =>
    JSON.stringify(v, (key, value) =>
      secret.test(key) || mask(key) !== key
        ? undefined
        : typeof value === "string"
          ? redactText(mask(value))
          : value,
    );
  function enqueue(row: Frame | Record<string, unknown>) {
    if (queued >= 12) {
      dropped++;
      return;
    }
    try {
      let text = clean(row);
      if (Buffer.byteLength(text) > maxRecord) {
        const { session, turn, path, save, world, at, status, ms, level } = row;
        text = clean({ session, turn, path, save, world, at, status, ms, level, truncated: true });
      }
      const file =
        [Date.now(), row.session, String(row.turn).padStart(6, "0"), randomUUID()].join("_") + ".json";
      queued++;
      tail = tail
        .then(async () => {
          await mkdir(dir, { recursive: true, mode: 0o700 });
          await writeFile(join(dir, file), text, { flag: "wx", mode: 0o600 });
          let size = 0;
          for (const [index, name] of (await files()).entries()) {
            const path = join(dir, name);
            size += (await stat(path)).size;
            if (index >= 500 || size > maxBytes) await unlink(path);
          }
        })
        .catch(() => {
          dropped++;
        })
        .finally(() => {
          queued--;
        });
    } catch {
      dropped++;
    }
  }
  const status = () => ({ level, paused, session, turn, totals, dropped, queued });
  return {
    status,
    flush: () => tail,
    async run(
      path: string,
      world: string,
      save: () => number | null,
      statusCode: () => number,
      run: () => Promise<void>,
    ) {
      if (level === "off" || paused || !actions.test(path)) return run();
      const row: Frame = {
        session,
        level,
        turn: ++turn,
        path,
        at: new Date().toISOString(),
        world,
        save: save(),
        calls: [],
      };
      const start = performance.now();
      const sum = totals;
      try {
        await active.run(row, run);
      } finally {
        try {
          row.ms = Math.round(performance.now() - start);
          row.status = statusCode();
          row.afterSave = save();
          for (const call of row.calls as (Call & { tokens?: number })[]) {
            sum.calls++;
            if (call.mode === "remote" || String(call.task) === "embedding" || String(call.task).startsWith("jev.")) {
              if (call.usage)
                for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const)
                  sum[k] += call.usage[k];
              else if (typeof call.tokens === "number"&&String(call.task).startsWith("jev.")) sum.input+=call.tokens;
                else if (typeof call.tokens === "number") sum.embeddingTokens += call.tokens;
              else sum.missingUsage++;
              const e = call.estimate;
              if (e && /^(USD|CNY)$/.test(e.currency))
                sum.costs[e.currency] = (sum.costs[e.currency] ?? 0) + e.amount;
              else sum.unpriced++;
            }
          }
          enqueue(row);
        } catch {
          dropped++;
        }
      }
    },
    async command(body: Record<string, unknown>) {
      const op = body.op;
      if (op === "start") {
        if (level !== "off" || (body.level !== "standard" && body.level !== "detail"))
          throw Error("invalid_start");
        level = body.level;
        paused = false;
        session = randomUUID();
        turn = 0;
        totals = counters();
      } else if (op === "stop") {
        level = "off";
        paused = false;
        await tail;
      } else if (op === "pause" || op === "resume") {
        if (level === "off") throw Error("inactive");
        paused = op === "pause";
      } else if (op === "list" || op === "read" || op === "mark") {
        await tail;
        let list: string[] = [];
        try {
          list = await files();
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
        if (op === "list") return { ...status(), files: list };
        const file = String(body.file);
        if (!namePattern.test(file) || !list.includes(file)) throw Error("invalid_record");
        const record = JSON.parse(await readFile(join(dir, file), "utf8"));
        if (op === "read") return { ...status(), record };
        if (typeof body.note !== "string" || !body.note.trim() || body.note.length > 500)
          throw Error("invalid_note");
        enqueue({
          session: file.split("_")[1],
          turn: Number(file.split("_")[2]),
          at: new Date().toISOString(),
          path: "mark",
          save: record.save,
          world: record.world,
          target: file,
          note: body.note.trim(),
        });
        await tail;
      } else if (op !== "status") throw Error("invalid_command");
      return status();
    },
  };
}
export type Journal = ReturnType<typeof createJournal>;

export function journalCall(entry: Call) {
  const row = active.getStore();
  if (!row) return;
  const { task, actor, mode, providerId, model, ms, usage, estimate, error } = entry;
  const meta = {
    task: task ?? "decision",
    actor,
    mode: mode ?? "rule",
    providerId,
    model,
    ms,
    usage,
    estimate,
    error: error ? "failed" : undefined,
  };
  row.calls.push(row.level === "detail" ? entry : meta);
}
