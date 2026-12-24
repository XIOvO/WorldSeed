import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PlayerStateProjection } from "../adapters/web-projection.ts";

/** Sidecar thumbnails/excerpts for the save browser. Non-authoritative UI metadata. */
export interface SaveEntryMeta {
  location: string;
  timeOfDay: "day" | "sunset" | "night";
  date: string;
  time: string;
  openingRequired: boolean;
  protagonistName: string | null;
  relationLabel: string | null;
  excerpt: string | null;
  updatedAt: string;
}

export interface SaveRow {
  number: number;
  kind: string;
  label: string;
  saveId: string;
  parent: number | null;
  createdAt: string;
}

export function createSaveMeta(root: () => string, relationLabels: Readonly<Record<string, string>> = {}) {
  const path = () => join(root(), "web-meta.json");
  let meta: Record<string, SaveEntryMeta> = {};
  if (existsSync(path())) {
    try {
      const parsed = JSON.parse(readFileSync(path(), "utf8")) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed as Record<string, SaveEntryMeta>;
    } catch {
      meta = {};
    }
  }

  function persist() {
    try {
      mkdirSync(root(), { recursive: true });
      writeFileSync(path(), JSON.stringify(meta, null, 2), "utf8");
    } catch {
      // Non-fatal: UI still works without sidecar thumbnails/excerpts.
    }
  }

  function relationLabel(projection: PlayerStateProjection): string | null {
    const raw = projection.opening.current?.answers?.relation;
    if (!raw) return null;
    const field = projection.opening.form?.fields.find(f => f.id === "relation");
    const matched = field && field.kind === "choice" ? field.options.find(o => o.id === raw) : undefined;
    return matched?.label ?? relationLabels[raw] ?? raw;
  }

  function record(saveNumber: number, projection: PlayerStateProjection) {
    const last = projection.transcript.at(-1);
    const answers = projection.opening.current?.answers;
    meta[String(saveNumber)] = {
      location: projection.location,
      timeOfDay: projection.timeOfDay,
      date: projection.clock?.date ?? "",
      time: projection.clock?.time ?? "",
      openingRequired: projection.opening.required,
      protagonistName: `${answers?.["family-name"] ?? ""}${answers?.["given-name"] ?? ""}`.trim() || answers?.name || null,
      relationLabel: relationLabel(projection),
      excerpt: last ? (last.speaker ? `${last.speaker}：${last.text}` : last.text).slice(0, 56) : null,
      updatedAt: new Date().toISOString(),
    };
    persist();
  }

  function copy(from: number, to: number) {
    const source = meta[String(from)];
    if (!source) return;
    meta[String(to)] = { ...source, updatedAt: new Date().toISOString() };
    persist();
  }

  function remove(saveNumber: number) {
    delete meta[String(saveNumber)];
    persist();
  }

  function overview(all: readonly SaveRow[], currentNumber: number | null) {
    const bySaveId = new Map<string, SaveRow[]>();
    for (const row of all) {
      const group = bySaveId.get(row.saveId);
      if (group) group.push(row);
      else bySaveId.set(row.saveId, [row]);
    }
    const worldlines = [...bySaveId.entries()].map(([saveId, rows]) => {
      const entries = rows
        .map(row => ({
          number: row.number, kind: row.kind, label: row.label, saveId: row.saveId, parent: row.parent,
          createdAt: row.createdAt, isCurrent: row.number === currentNumber, meta: meta[String(row.number)] ?? null,
        }))
        .sort((a, b) => (a.isCurrent !== b.isCurrent ? (a.isCurrent ? -1 : 1) : b.number - a.number));
      const namedMeta = entries.find(e => e.meta?.protagonistName)?.meta ?? entries.find(e => e.meta)?.meta ?? null;
      const latestAt = entries.reduce((best, e) => {
        const ts = e.meta?.updatedAt ?? e.createdAt;
        return ts > best ? ts : best;
      }, "");
      return {
        saveId,
        protagonistName: namedMeta?.protagonistName ?? null,
        relationLabel: namedMeta?.relationLabel ?? null,
        openingRequired: entries.every(e => (e.meta ? e.meta.openingRequired : false)),
        latestAt,
        branchCount: entries.filter(e => e.kind === "branch").length,
        checkpointCount: entries.filter(e => e.kind === "checkpoint").length,
        isCurrent: entries.some(e => e.isCurrent),
        entries,
      };
    });
    worldlines.sort((a, b) => (a.isCurrent !== b.isCurrent ? (a.isCurrent ? -1 : 1) : b.latestAt.localeCompare(a.latestAt)));
    return { currentNumber, worldlines };
  }

  return { get: (n: number) => meta[String(n)], record, copy, remove, overview };
}
