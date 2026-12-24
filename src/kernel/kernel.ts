import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type { Candidate, Command, DomainDefinition, DomainRegistry, Event, Json, Receipt } from "../sdk/index.ts";
import type { PreparedHandler, PreparedRegistry, PreparedTicket, PrepareResult } from "../sdk/services/prepared.ts";
import type { GroupRequest, GroupStep, GroupTicket, GroupPrepareResult } from "../sdk/services/atomic-group.ts";

/** Deterministic JSON, used for exact composition and receipt identity. */
export function canonical(value: Json): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, canonical).join(",")}]`;
  if (typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  throw new Error("json_invalid");
}
export const fingerprint = (value: Json) => createHash("sha256").update(canonical(value)).digest("hex");
const decode = (value: unknown): Json => JSON.parse(String(value));
const namespacePattern = /^[a-z][a-z0-9-]*$/;
const belongs = (namespace: string, type: string) => type.startsWith(`${namespace}.`) && /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(type);
interface PreparedRecord {
  command: Command; hash: string; revision: number; handler: PreparedHandler;
  signal?: AbortSignal; expires: number; cancelled: boolean;
}
interface GroupRecord {
  id: string; hash: string; revision: number;
  steps: { step: GroupStep; namespace: string; domain: DomainDefinition; prepared?: PreparedHandler }[];
  signal?: AbortSignal; expires: number; cancelled: boolean;
}

/** Trusted application code only. Synchronous, transaction-bound, never injected into plugins. */
export interface StateCodec {
  write(db: DatabaseSync, previous: Json | undefined, next: Json): Json;
  read(db: DatabaseSync, header: Json): Json;
}
export interface StateLayout {
  readonly id: string;
  readonly schema: string;
  readonly version: number;
  readonly codecs: ReadonlyMap<string, StateCodec>;
}

export function encodeState(db: DatabaseSync, codec: StateCodec, previous: Json | undefined, next: Json) {
  if (!db.isTransaction) throw Error("storage_transaction_required");
  return canonical({ header: codec.write(db, previous, next), digest: fingerprint(next) });
}
export function decodeState(db: DatabaseSync, codec: StateCodec, value: unknown): Json {
  const record = decode(value);
  if (!record || typeof record !== "object" || Array.isArray(record) || !Object.hasOwn(record, "header"))
    throw Error("storage_header_invalid");
  const state = codec.read(db, record.header);
  const encoded = canonical(state);
  if (createHash("sha256").update(encoded).digest("hex") !== record.digest) throw Error("storage_integrity_failed");
  return decode(encoded);
}

/** Only state/command/event transaction machinery. No domain-specific imports. */
export class Kernel {
  private readonly db: DatabaseSync;
  private readonly domains = new Map<string, DomainDefinition>();
  private readonly prepared = new Map<string, PreparedHandler>();
  private readonly tickets = new WeakMap<PreparedTicket, PreparedRecord>();
  private readonly groups = new WeakMap<GroupTicket, GroupRecord>();
  private ready = false;
  private closed = false;
  private busy = false;

  private readonly layout?: StateLayout;
  // Compare DB headers on every access. Rollback restores the previous header; external writes
  // invalidate even an unchanged header. Decode a fresh object for each caller.
  private readonly snapshots = new Map<string, { header: string; generation: number; json: string }>();
  constructor(path: string, composition: string, layout?: StateLayout) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA foreign_keys=ON");
      // Existing stores must match before DDL, initialization or world writes.
      const hasMeta = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'").get();
      if (hasMeta) {
        const stored = this.db.prepare("SELECT value FROM meta WHERE key='composition'").get();
        if (stored?.value !== composition) throw new Error("composition_incompatible");
        const marker = this.db.prepare("SELECT value FROM meta WHERE key='storage'").get();
        if (marker) {
          if (!layout || marker.value !== layout.id ||
              this.db.prepare("PRAGMA user_version").get()!.user_version !== layout.version)
            throw Error("storage_incompatible");
          this.layout = layout;
        } else if (this.db.prepare("PRAGMA user_version").get()!.user_version !== 0) throw Error("storage_incompatible");
      } else {
        this.layout = layout;
        if (this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").get()) throw new Error("save_unrecognized");
        this.db.exec("BEGIN IMMEDIATE");
        try {
          this.db.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
            CREATE TABLE state(namespace TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
            CREATE TABLE events(sequence INTEGER PRIMARY KEY,command_id TEXT NOT NULL,type TEXT NOT NULL,payload TEXT NOT NULL) STRICT;
            CREATE TABLE receipts(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,value TEXT NOT NULL) STRICT;`);
          this.db.prepare("INSERT INTO meta VALUES('composition',?)").run(composition);
          if (layout) {
            this.db.exec(layout.schema);
            if (this.db.prepare("PRAGMA user_version").get()!.user_version !== layout.version)
              throw Error("storage_incompatible");
            this.db.prepare("INSERT INTO meta VALUES('storage',?)").run(layout.id);
          }
          this.db.exec("COMMIT");
        } catch (error) { this.db.exec("ROLLBACK"); throw error; }
      }
    } catch (error) { this.db.close(); throw error; }
  }

  /** Only this narrow object is made available to trusted domain plugins. */
  get registry(): DomainRegistry { return { register: definition => this.register(definition) }; }
  get preparedRegistry(): PreparedRegistry {
    return { register: (type, handler) => {
      if (this.ready || this.closed) throw new Error("registration_closed");
      const namespace = type.split(".")[0];
      const domain = this.domains.get(namespace);
      if (!domain || !belongs(namespace, type) || typeof handler !== "function" || Object.hasOwn(domain.commands, type) || this.prepared.has(type)) throw new Error("prepared_registration_conflict");
      this.prepared.set(type, handler);
      return () => { if (this.prepared.get(type) === handler) this.prepared.delete(type); };
    } };
  }

  private register(definition: DomainDefinition) {
    if (this.ready || this.closed) throw new Error("registration_closed");
    const name = definition.namespace;
    if (!namespacePattern.test(name) || this.domains.has(name)) throw new Error("domain_conflict");
    if (![...Object.keys(definition.commands), ...Object.keys(definition.reducers)].every(type => belongs(name, type))) throw new Error("domain_owner_mismatch");
    const frozen = { ...definition, initial: decode(canonical(definition.initial)), commands: { ...definition.commands }, reducers: { ...definition.reducers } };
    this.domains.set(name, frozen);
    return { read: () => this.read(name), dispose: () => { this.domains.delete(name); } };
  }

  seal() {
    if (this.ready || this.closed) throw new Error("kernel_not_bootable");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db.prepare("SELECT namespace FROM state").all().map(row => String(row.namespace));
      if (existing.length && (existing.length !== this.domains.size || existing.some(name => !this.domains.has(name)))) throw new Error("domain_set_incompatible");
      if (this.layout && this.db.prepare("PRAGMA foreign_key_check").get()) throw Error("storage_foreign_key_failed");
      if (!existing.length && this.db.prepare("SELECT 1 FROM events LIMIT 1").get()) throw Error("domain_set_incompatible");
      for (const [name, domain] of this.domains) {
        const codec = this.layout?.codecs.get(name);
        if (!existing.length) {
          const value = codec ? encodeState(this.db, codec, undefined, domain.initial) : canonical(domain.initial);
          this.db.prepare("INSERT INTO state VALUES(?,?)").run(name, value);
        }
        if (codec) this.read(name);
      }
      this.db.exec("COMMIT"); this.ready = true;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  private read(namespace: string): Json {
    if (this.closed || !this.domains.has(namespace)) throw new Error("domain_unavailable");
    const row = this.db.prepare("SELECT value FROM state WHERE namespace=?").get(namespace);
    const codec = this.layout?.codecs.get(namespace);
    if (!row) {
      if (this.ready) throw Error("domain_state_missing");
      return decode(canonical(this.domains.get(namespace)!.initial));
    }
    if (!codec) return decode(row.value);
    const header = String(row.value), generation = Number(this.db.prepare("PRAGMA data_version").get()!.data_version);
    const snapshot = this.snapshots.get(namespace);
    if (snapshot?.header === header && snapshot.generation === generation) return decode(snapshot.json);
    const state = decodeState(this.db, codec, header);
    this.snapshots.set(namespace, { header, generation, json: JSON.stringify(state) });
    return state;
  }

  private available() {
    if (!this.ready || this.closed || this.busy) throw new Error("kernel_unavailable");
  }

  private revision(): number {
    return Number(this.db.prepare("SELECT COALESCE(MAX(sequence),0) AS revision FROM events").get()!.revision);
  }

  private prior(id: string, hash: string): Receipt | undefined {
    const row = this.db.prepare("SELECT fingerprint,value FROM receipts WHERE id=?").get(id);
    if (!row) return undefined;
    if (row.fingerprint !== hash) throw new Error("command_id_conflict");
    return JSON.parse(String(row.value)) as Receipt;
  }

  prepare(command: Command, signal?: AbortSignal): PrepareResult {
    this.available();
    if (!command.id || !command.type) throw new Error("command_invalid");
    if (!this.domains.has(command.type.split(".")[0])) throw new Error("command_unavailable");
    const handler = this.prepared.get(command.type);
    if (!handler) throw new Error("command_unavailable");
    const snapshot = { id: command.id, type: command.type, payload: decode(canonical(command.payload)) };
    const hash = fingerprint({ type: snapshot.type, payload: snapshot.payload });
    const prior = this.prior(snapshot.id, hash);
    if (prior) return { kind: "committed", receipt: prior };
    if (signal?.aborted) throw new Error("prepared_cancelled");
    const revision = this.revision();
    const ticket = Object.freeze({ revision });
    this.tickets.set(ticket, { command: snapshot, hash, revision, handler, signal, expires: performance.now() + 60_000, cancelled: false });
    return { kind: "ready", ticket };
  }

  cancelPrepared(ticket: PreparedTicket): void {
    this.available();
    const record = this.tickets.get(ticket);
    if (!record) throw new Error("prepared_invalid");
    record.cancelled = true;
  }

  executePrepared(ticket: PreparedTicket, candidate: Json): Receipt {
    this.available();
    const record = this.tickets.get(ticket);
    if (!record) throw new Error("prepared_invalid");
    return this.commit(record.command, record.hash, { record, candidate });
  }

  execute(command: Command): Receipt {
    this.available();
    if (!command.id || !command.type) throw new Error("command_invalid");
    if (this.prepared.has(command.type)) throw new Error("command_unavailable");
    const inputHash = fingerprint({ type: command.type, payload: command.payload });
    return this.commit(command, inputHash);
  }

  prepareGroup(request: GroupRequest, signal?: AbortSignal): GroupPrepareResult {
    this.available();
    if (typeof request?.id !== "string" || !request.id.trim() || request.id.length > 512 || !Array.isArray(request.steps) || request.steps.length < 2 || request.steps.length > 16) throw Error("group_invalid");
    const id = request.id;
    const steps = decode(canonical(request.steps as unknown as Json)) as unknown as GroupStep[];
    const namespaces = new Set<string>();
    const resolved = steps.map(step => {
      if (!step || typeof step.type !== "string" || !["sync", "prepared"].includes(step.mode) || Object.keys(step).length !== 3 || !Object.hasOwn(step, "payload")) throw Error("group_invalid");
      const namespace = step.type.split(".")[0];
      if (!belongs(namespace, step.type) || namespaces.has(namespace)) throw Error("group_owner_conflict");
      namespaces.add(namespace);
      const domain = this.domains.get(namespace), prepared = this.prepared.get(step.type);
      if (!domain || (step.mode === "prepared" ? !prepared : prepared || !Object.hasOwn(domain.commands, step.type))) throw Error("command_unavailable");
      return { step, namespace, domain, prepared: step.mode === "prepared" ? prepared : undefined };
    });
    const hash = fingerprint({ atomicGroup: steps as unknown as Json });
    const prior = this.prior(id, hash);
    if (prior) return { kind: "committed", receipt: prior };
    if (signal?.aborted) throw Error("prepared_cancelled");
    const revision = this.revision(), ticket: GroupTicket = Object.freeze({ revision, kind: "atomic-group" });
    this.groups.set(ticket, { id, hash, revision, steps: resolved, signal, expires: performance.now() + 60_000, cancelled: false });
    return { kind: "ready", ticket };
  }

  cancelGroup(ticket: GroupTicket): void {
    this.available();
    const record = this.groups.get(ticket); if (!record) throw Error("group_ticket_invalid");
    record.cancelled = true;
  }

  executeGroup(ticket: GroupTicket, candidates: readonly Json[]): Receipt {
    this.available();
    const record = this.groups.get(ticket); if (!record) throw Error("group_ticket_invalid");
    this.busy = true;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const prior = this.prior(record.id, record.hash);
        if (prior) { this.db.exec("COMMIT"); return prior; }
        if (record.cancelled || record.signal?.aborted) throw Error("prepared_cancelled");
        if (performance.now() >= record.expires) throw Error("prepared_expired");
        if (record.revision !== this.revision()) throw Error("prepared_stale");
        if (!Array.isArray(candidates) || candidates.length !== record.steps.length) throw Error("group_candidates_invalid");
        const inputs = decode(canonical(candidates as Json[])) as Json[];
        const events: Event[] = [];
        for (const [i, entry] of record.steps.entries()) {
          const { namespace, domain, step, prepared } = entry;
          if (this.domains.get(namespace) !== domain || (prepared && this.prepared.get(step.type) !== prepared)) throw Error("command_unavailable");
          if (step.mode === "sync" && inputs[i] !== null) throw Error("group_candidates_invalid");
          const current = this.read(namespace);
          const outputs = prepared ? prepared(structuredClone(current), structuredClone(step.payload), structuredClone(inputs[i])) : domain.commands[step.type](structuredClone(current), structuredClone(step.payload));
          events.push(...this.applyCandidates(record.id, namespace, domain, current, outputs));
        }
        if (record.cancelled || record.signal?.aborted) throw Error("prepared_cancelled");
        if (performance.now() >= record.expires) throw Error("prepared_expired");
        const receipt = this.saveReceipt(record.id, record.hash, events);
        this.db.exec("COMMIT"); return receipt;
      } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    } finally { this.busy = false; }
  }

  /** Shared owner validation and event/state writes; caller owns the single transaction. */
  private applyCandidates(id: string, namespace: string, domain: DomainDefinition, current: Json, candidates: readonly Candidate[]): Event[] {
    if (!Array.isArray(candidates) || candidates.length === 0) throw new Error("candidate_required");
    const events: Event[] = [];
    const previous = current;
    let encoded = "";
    for (const candidate of candidates) {
      if (!belongs(namespace, candidate.type) || !Object.hasOwn(domain.reducers, candidate.type)) throw new Error("event_owner_mismatch");
      const payload = decode(canonical(candidate.payload));
      encoded = canonical(domain.reducers[candidate.type](structuredClone(current), structuredClone(payload)));
      current = decode(encoded);
      const inserted = this.db.prepare("INSERT INTO events(command_id,type,payload) VALUES(?,?,?)").run(id, candidate.type, canonical(payload));
      events.push({ sequence: Number(inserted.lastInsertRowid), commandId: id, type: candidate.type, payload });
    }
    const codec = this.layout?.codecs.get(namespace);
    const value = codec ? canonical({ header: codec.write(this.db, previous, current),
      digest: createHash("sha256").update(encoded).digest("hex") }) : encoded;
    if (this.db.prepare("UPDATE state SET value=? WHERE namespace=?").run(value, namespace).changes !== 1)
      throw Error("domain_state_missing");
    if (codec) this.snapshots.set(namespace, { header: value, json: encoded,
      generation: Number(this.db.prepare("PRAGMA data_version").get()!.data_version) });
    return events;
  }

  private saveReceipt(id: string, hash: string, events: Event[]): Receipt {
    const receipt = { commandId: id, events, revision: events.at(-1)!.sequence };
    this.db.prepare("INSERT INTO receipts VALUES(?,?,?)").run(id, hash, JSON.stringify(receipt));
    return receipt;
  }

  private commit(command: Command, inputHash: string, prepared?: { record: PreparedRecord; candidate: Json }): Receipt {
    const namespace = command.type.split(".")[0];
    this.busy = true;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const prior = this.prior(command.id, inputHash);
        if (prior) {
          this.db.exec("COMMIT"); return prior;
        }
        if (prepared) {
          const { record } = prepared;
          if (record.cancelled || record.signal?.aborted) throw new Error("prepared_cancelled");
          if (performance.now() >= record.expires) throw new Error("prepared_expired");
          if (record.revision !== this.revision()) throw new Error("prepared_stale");
          if (this.prepared.get(command.type) !== record.handler) throw new Error("command_unavailable");
        }
        const domain = this.domains.get(namespace);
        const handler = domain && Object.hasOwn(domain.commands, command.type) ? domain.commands[command.type] : undefined;
        if (!domain || (!prepared && !handler)) throw new Error("command_unavailable");
        const current = this.read(namespace);
        const candidates = prepared
          ? prepared.record.handler(structuredClone(current), decode(canonical(command.payload)), decode(canonical(prepared.candidate)))
          : handler!(structuredClone(current), decode(canonical(command.payload)));
        const events = this.applyCandidates(command.id, namespace, domain, current, candidates);
        const receipt = this.saveReceipt(command.id, inputHash, events);
        this.db.exec("COMMIT"); return receipt;
      } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    } finally { this.busy = false; }
  }

  latestSequence(): number {
    if (this.closed) throw new Error("kernel_unavailable");
    return this.revision();
  }

  history(): Event[] {
    return this.historySince(0);
  }

  historySince(cursor: number): Event[] {
    if (this.closed) throw new Error("kernel_unavailable");
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error("event_cursor_invalid");
    return this.db.prepare("SELECT * FROM events WHERE sequence > ? ORDER BY sequence").all(cursor).map(row => ({ sequence: Number(row.sequence), commandId: String(row.command_id), type: String(row.type), payload: decode(row.payload) }));
  }
  close() { if (!this.closed) { this.ready = false; this.closed = true; this.snapshots.clear(); this.db.close(); } }
}
