import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { boot } from "../host/boot.ts";
import { canonical, fingerprint } from "../kernel/kernel.ts";
import { object, string, type Json, type WorldProfile } from "../sdk/index.ts";
import type { StoryLifecycleState } from "../sdk/services/story-lifecycle.ts";
import { parseStoryTime, type StoryProgress } from "../sdk/services/story.ts";
import type { StoryNodeState } from "../sdk/services/unified-story.ts";
import { withUnifiedStory } from "../worlds/story-world.ts";
import { publishSave, requireFreePath } from "./save-publication.ts";

const manifest = (profile: WorldProfile) => fingerprint({
  id: profile.id, plugins: profile.plugins.map(({ module, config }) => ({ id: module.id, version: module.version, config })),
});
const readJson = (value: unknown) => JSON.parse(String(value)) as Json;
const conflict = (detail: string): never => { throw Error(`story_upgrade_conflict:${detail}`); };

function convert(db: DatabaseSync, source: WorldProfile) {
  const owner = source.plugins.find(entry => entry.module.id === "story")!;
  const lifecycle = source.plugins.find(entry => entry.module.id === "story-lifecycle")!;
  const definitions = object(owner.config).nodes as Json[];
  const managed = new Map((object(lifecycle.config).nodes as Json[]).map(row => [string(object(row).id), object(row)]));
  const catalog = new Set(definitions.map(row => string(object(row).id)));
  const state = (ns: string) => object(readJson(db.prepare("SELECT value FROM state WHERE namespace=?").get(ns)?.value));
  const story = state("story"), life = state("story-life");
  const savedStory = object(story.progress), savedLife = object(life.nodes);
  const historyStory: Record<string, Json> = {}, historyLife: Record<string, Json> = {};
  const storySources = new Map<string, number>();
  const activations = new Map<string, string>();
  const sources = new Map<number, { type: string; payload: Json }>();
  let batch = 0, cursor = 0;

  for (const row of db.prepare("SELECT sequence,type,payload FROM events ORDER BY sequence").iterate()) {
    const type = String(row.type), sequence = Number(row.sequence), payload = readJson(row.payload);
    sources.set(sequence, { type, payload });
    if (["story.triggered", "story.historical", "story.completed", "story.expired"].includes(type)) {
      const event = object(payload), progress = object(event.progress), id = string(progress.id);
      if (!catalog.has(id)) conflict(id);
      historyStory[id] = event.progress;
      storySources.set(id, sequence);
      batch = Number(event.batch);
    } else if (type === "story-life.ingested") {
      const event = object(payload);
      cursor = Number(event.cursor);
      Object.assign(historyLife, object(event.changes));
    } else if (type === "story-life.offer-ready" || type === "story-life.closed") {
      const event = object(payload);
      historyLife[string(event.id)] = event.progress;
    }
  }
  if (story.batch !== batch || life.cursor !== cursor || canonical(savedStory) !== canonical(historyStory) ||
      canonical(savedLife) !== canonical(historyLife)) conflict("journal_snapshot");

  const activationBindings = new Map<string, { node: string; entity: Json }[]>();
  for (const [id, definition] of managed) {
    for (const effect of definition.effects as Json[]) {
      const rule = object(effect);
      if (rule.effect !== "activate") continue;
      const type = string(rule.event);
      activationBindings.set(type, [...(activationBindings.get(type) ?? []), { node: id, entity: rule.entity }]);
    }
  }
  for (const [sequence, event] of sources) {
    if (sequence > cursor) break;
    const bindings = activationBindings.get(event.type);
    if (!bindings) continue;
    const payload = object(event.payload);
    for (const { node, entity } of bindings) {
      if (payload.id === entity) activations.set(node, string(payload.at));
    }
  }

  const nodes: Record<string, StoryNodeState> = {};
  const recovered: string[] = [];
  for (const id of new Set([...Object.keys(savedStory), ...Object.keys(savedLife)])) {
    if (!catalog.has(id) || (!managed.has(id) && Object.hasOwn(savedLife, id))) conflict(id);
    const progression = savedStory[id] as unknown as StoryProgress | undefined;
    const previous = savedLife[id] as unknown as StoryLifecycleState | undefined;
    if (progression?.phase === "historical") {
      if (previous && (!["pending", "expired", "historical"].includes(previous.phase) ||
          previous.attempt !== 0 || activations.has(id))) conflict(id);
      if (previous?.phase === "expired") {
        recovered.push(id);
      }
      nodes[id] = { phase: "historical", historicalAt: progression.at };
      continue;
    }
    if (previous?.phase === "historical" || (previous?.eligible && !progression) ||
        (progression?.phase === "completed" && managed.has(id)) ||
        (progression?.phase === "expired" && previous && !["pending", "expired"].includes(previous.phase))) conflict(id);
    const triggeredAt = progression?.phase === "completed" ? progression.triggeredAt :
      progression?.phase === "triggered" ? progression.at : undefined;
    const startedAt = activations.get(id);
    const previousOutcome = previous?.outcome;
    const outcome = previousOutcome ?? (managed.has(id) && progression?.phase === "expired" ? {
      key: "deadline-expired", summary: "剧情期限已结束", evidenceIds: [storySources.get(id)!], resolvedAt: progression.at,
    } : undefined);
    if ((previous?.phase === "active" || previous?.phase === "resolved") && (!triggeredAt || !startedAt)) conflict(id);
    if ((previous?.phase === "deferred" || previous?.offered) && !triggeredAt) conflict(id);
    if (previous?.phase === "deferred" && !previous.retryAt) conflict(id);
    if (startedAt && (!triggeredAt || parseStoryTime(startedAt) < parseStoryTime(triggeredAt))) conflict(id);
    if ((previous?.phase === "resolved" || previous?.phase === "invalidated") && !outcome?.evidenceIds.length) conflict(id);
    if (previousOutcome?.evidenceIds.some(sequence => !sources.has(sequence) || sequence > cursor)) conflict(id);
    if (outcome && (previous?.phase === "resolved" || previous?.phase === "invalidated")) {
      const effect = previous.phase === "resolved" ? "resolve" : "invalidate";
      const confirmed = outcome.evidenceIds.some(sequence => {
        const fact = sources.get(sequence)!;
        const payload = object(fact.payload);
        return (managed.get(id)!.effects as Json[]).some(value => {
          const rule = object(value);
          return rule.effect === effect && rule.event === fact.type && rule.entity === payload.id &&
            payload.result === outcome.key && payload.at === outcome.resolvedAt;
        });
      });
      if (!confirmed) conflict(id);
    }
    const phase = progression?.phase === "expired" ? "expired" :
      progression?.phase === "completed" ? "resolved" : previous?.phase ?? "pending";
    const endedAt = outcome?.resolvedAt ??
      (progression?.phase === "expired" || progression?.phase === "completed" ? progression.at : undefined);
    nodes[id] = { phase, ...(triggeredAt ? { triggeredAt } : {}), ...(startedAt ? { startedAt } : {}),
      ...(endedAt ? { endedAt } : {}), ...(outcome ? { outcome } : {}),
      ...(previous ? { progress: { attempt: previous.attempt,
        ...(previous.offered === undefined ? {} : { offered: previous.offered }),
        ...(previous.retryAt === undefined ? {} : { retryAt: previous.retryAt }),
      } } : {}),
    };
  }
  return { state: { version: 1, batch, cursor, nodes } as unknown as Json, recovered };
}

/** Explicit offline upgrade. Publishes a fresh copy only after validation and normal boot. */
export async function upgradeStorySave(sourcePath: string, destinationPath: string, source: WorldProfile) {
  const target = withUnifiedStory(source);
  const output = resolve(destinationPath);
  requireFreePath(output, "story_upgrade_output_exists");
  const staging = mkdtempSync(join(dirname(output), ".story-upgrade-"));
  const file = join(staging, "world.sqlite");
  try {
    const original = new DatabaseSync(sourcePath, { readOnly: true });
    try { await backup(original, file); }
    finally { original.close(); }

    const copy = new DatabaseSync(file);
    let recovered: string[];
    try {
      copy.exec("BEGIN IMMEDIATE");
      if (copy.prepare("SELECT value FROM meta WHERE key='composition'").get()?.value !== manifest(source)) {
        throw Error("story_upgrade_source_mismatch");
      }
      const result = convert(copy, source);
      copy.prepare("UPDATE state SET value=? WHERE namespace='story'").run(canonical(result.state));
      copy.prepare("DELETE FROM state WHERE namespace='story-life'").run();
      copy.prepare("UPDATE meta SET value=? WHERE key='composition'").run(manifest(target));
      copy.exec("COMMIT");
      recovered = result.recovered;
    } catch (error) {
      copy.exec("ROLLBACK");
      throw error;
    } finally { copy.close(); }

    const probe = await boot(target, file);
    await probe.close();
    await publishSave(file, output, "story_upgrade_output_exists");
    return { profile: target, recoveredHistoricalNodes: recovered };
  } finally {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(file + suffix, { force: true });
    rmdirSync(staging);
  }
}
