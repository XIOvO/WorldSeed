import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { object, string } from "../../sdk/index.ts";
import { openPlayerWorld } from "../player-world.ts";

export type LanguageView = "zh-first" | "original-first" | "zh" | "original";
export type Subtitle = { text: string; note?: { quote: string; explanation: string } };
export type Translator = (input: { original: string; terms: [string,string][] }, signal: AbortSignal) => Promise<unknown>;
export type SubtitleSettings = {
  branch: string; version: string; directory?: string; translate?: Translator;
  /** Only unconditionally public vocabulary known from the start of this branch. */
  publicTerms?: readonly [string,string][];
};

type Game = Awaited<ReturnType<typeof openPlayerWorld>>;
type Speech = { id: string; speaker: string | null; original: string };
type Entry = { speech: Speech; key: string; terms: [string,string][]; subtitle?: Subtitle; failed?: boolean };

function clean(value: unknown, limit: number): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= limit && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}
function parse(value: unknown, original: string): Subtitle {
  const v = value as Partial<Subtitle> | null;
  if (!v || !clean(v.text, 2400) || Object.keys(v).some(k => k !== "text" && k !== "note"))
    throw Error("subtitle_invalid");
  if (v.note === undefined) return { text: v.text };
  const n = v.note;
  if (!n || !clean(n.quote, 80) || !original.includes(n.quote) || !clean(n.explanation, 180) ||
      Object.keys(n).length !== 2) throw Error("subtitle_note_invalid");
  return { text: v.text, note: { quote: n.quote, explanation: n.explanation } };
}

// A player exchange or explicit invitation anchors any additional speech in the same command.
// Never pass arbitrary NPC transcript entries, internal identifiers or invitation actions to the UI.
function witnessed(game: Game): Speech[] {
  const rows: Speech[] = [], labels = new Map<string,string>();
  let anchor: string | undefined;
  for (const event of game.host.history()) {
    const id = "face-" + event.sequence;
    if (event.type === "talk.invited") { anchor = event.commandId; continue; }
    const first = event.type === "talk.spoke";
    if (!first && !(event.type === "talk.actor-spoke" && anchor === event.commandId)) continue;
    const p = object(event.payload);
    if (first) {
      anchor = event.commandId;
      rows.push({ id: id+"-player", speaker: null, original: string(p.player) });
    }
    const actor = string(first ? p.character : p.speaker);
    if (!labels.has(actor)) labels.set(actor, "对话者" + (labels.size + 1));
    rows.push({ id, speaker: labels.get(actor)!, original: string(first ? p.reply : p.text) });
  }
  return rows;
}

function messages(game: Game, thread: number): Speech[] {
  const phone = game.phone;
  if (!phone) throw Error("phone_unavailable");
  const names = new Map(phone.contacts().map(c => [c.actor, c.name]));
  return phone.history(thread).map(m => ({
    id: "phone-" + thread + "-" + m.id,
    speaker: m.actor === null ? null : names.get(m.actor) ?? "联系人",
    original: m.text,
  }));
}

// Disposable side files, never written through the world's database or included in its identity.
function persist(directory: string, key: string, subtitle: Subtitle) {
  const temporary = join(directory, randomUUID()+".tmp");
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(temporary, JSON.stringify(subtitle), { flag: "wx" });
    renameSync(temporary, join(directory,key+".json"));
  } catch {
    try { unlinkSync(temporary); } catch { /* read-only or unavailable cache */ }
  }
}

/** Trusted application facade. Give the UI only the projection, never the host. */
export async function openSubtitledWorld(profile: Parameters<typeof openPlayerWorld>[0], path: string, settings: SubtitleSettings) {
  const { branch, version, directory, translate } = settings;
  if (!branch.trim() || !version.trim()) throw Error("subtitle_config_invalid");
  const vocabulary = structuredClone(settings.publicTerms ?? []);
  const game = await openPlayerWorld(profile, path);
  const lifetime = new AbortController();
  const entries = new Map<string,Entry>(), pending = new Map<string,Promise<boolean>>();

  function register(speech: Speech) {
    const existing = entries.get(speech.id);
    if (existing) return existing;
    const terms = vocabulary.filter(([word]) => word && speech.original.includes(word)).slice(0,8);
    const key = createHash("sha256").update(JSON.stringify([
      profile.id, branch, speech.id, speech.original, "zh-Hans", version, terms,
    ])).digest("hex");
    const entry: Entry = { speech, key, terms };
    if (directory && speech.speaker !== null) {
      try {
        entry.subtitle = parse(JSON.parse(readFileSync(join(directory,key+".json"),"utf8")), speech.original);
      } catch { /* absent or corrupt cache is a miss */ }
    }
    entries.set(speech.id, entry);
    return entry;
  }

  function read(thread?: number, view: LanguageView = "zh-first", notes = false) {
    if (lifetime.signal.aborted) throw Error("subtitles_closed");
    return (thread === undefined ? witnessed(game) : messages(game,thread)).map(speech => {
      const { subtitle, failed } = register(speech);
      const { original, id } = speech;
      const zh = subtitle?.text;
      const main = zh && (view === "zh-first" || view === "zh") ? zh : original;
      const secondary = zh && zh !== original ?
        view === "zh-first" ? original : view === "original-first" ? zh : undefined : undefined;
      const status = speech.speaker === null ? "player" : pending.has(id) ? "pending" :
        failed ? "failed" : subtitle ? "ready" : translate ? "missing" : "disabled";
      return { ...speech, status, main, secondary, note: notes && view !== "original" ? subtitle?.note?.explanation : undefined };
    });
  }

  // Resolve only previously projected IDs. No caller-supplied prompt, speaker or transcript.
  function request(id: string, refresh = false): Promise<boolean> {
    const entry = entries.get(id);
    if (lifetime.signal.aborted || !entry || entry.speech.speaker === null) return Promise.resolve(false);
    const running = pending.get(id);
    if (running) return running;
    if (entry.subtitle && !refresh) return Promise.resolve(true);
    if (!translate) return Promise.resolve(false);
    const { original } = entry.speech;
    const signal = lifetime.signal;
    const task = Promise.resolve().then(async () => {
      if (signal.aborted) return false;
      const result = await translate({ original, terms: structuredClone(entry.terms) }, signal);
      if (signal.aborted) return false;
      const subtitle = parse(result,original);
      if (directory) persist(directory,entry.key,subtitle);
      entry.subtitle = subtitle;
      entry.failed = false;
      return true;
    }).catch(() => {
      if (!signal.aborted) entry.failed = true;
      return false;
    }).finally(() => pending.delete(id));
    pending.set(id,task);
    return task;
  }
  return { ...game, subtitles: { read, request }, close() {
    lifetime.abort();
    entries.clear();
    return game.close();
  } };
}
