import { cifStore } from "./cif-store.ts";
import { canonical, decodeState } from "../kernel/kernel.ts";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const sql = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

/** Private, cross-actor diagnostics for closed local saves. The caller closes the memory database. */
export function inspectCifRuntime(path: string): DatabaseSync {
  const source = new DatabaseSync(path, { readOnly: true });
  const rows = (() => {
    try {
      source.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN");
      const marker = source.prepare("SELECT value FROM meta WHERE key='storage'").get();
      if (marker && marker.value !== cifStore.id) throw Error("cif_runtime_incompatible");
      if (marker && source.prepare("PRAGMA foreign_key_check").get()) throw Error("FOREIGN KEY violation");
      return source.prepare(`SELECT namespace, value FROM state
        WHERE namespace IN ('cognition','evidence','daily-memory','character-state','clock')`).all().map(row => {
          const codec = marker && cifStore.codecs.get(String(row.namespace));
          return codec ? { namespace: row.namespace, value: canonical(decodeState(source, codec, row.value)) } : row;
        });
    } finally { source.close(); }
  })();
  const data = new Map(rows.map(r => [r.namespace, r.value]));
  function domain(name: string, list: string, version?: number) {
    const raw = data.get(name);
    const s = typeof raw === "string" ? JSON.parse(raw) : undefined;
    if (!Array.isArray(s?.[list]) || (version !== undefined && s.schemaVersion !== version))
      throw Error("cif_runtime_incompatible");
  }
  domain("cognition", "actors", 6);
  domain("evidence", "records", 2);
  domain("daily-memory", "actors");
  if (data.has("character-state")) {
    domain("character-state", "actors");
    const clock = data.get("clock");
    if (typeof clock !== "string" || !Number.isSafeInteger(JSON.parse(clock)?.second))
      throw Error("cif_runtime_incompatible");
  }

  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; BEGIN");
    db.exec(sql("./cif-runtime.sql"));
    db.exec("CREATE TEMP TABLE input(namespace TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT");
    const add = db.prepare("INSERT INTO input VALUES (?,?)");
    for (const row of rows) add.run(row.namespace, row.value);
    db.exec(sql("./cif-runtime-v6.sql"));
    db.exec("COMMIT; PRAGMA query_only=ON");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
