import { chmodSync, linkSync, lstatSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { boot } from "../host/boot.ts";
import type { WorldProfile } from "../sdk/index.ts";
import { planAdditiveSaveUpgrade, requireSaveComposition } from "./save-upgrade-preview.ts";

type Plan = ReturnType<typeof planAdditiveSaveUpgrade>;

function requireFreePath(path: string) {
  // An orphaned journal could be picked up by SQLite when the new save is opened.
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) throw Error("save_upgrade_destination_exists");
  }
}

async function checkBoot(profile: WorldProfile, path: string) {
  const host = await boot(profile, path);
  await host.close();
}

const schemaQuery = "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name";

function namespaces(db: DatabaseSync): string[] {
  return db.prepare("SELECT namespace FROM state ORDER BY namespace").all().map(row => String(row.namespace));
}

function originalNamespaceLayout(templatePath: string, plan: Plan): string[] {
  const template = new DatabaseSync(templatePath, { readOnly: true });
  try {
    requireSaveComposition(template, plan.from);
    return namespaces(template);
  } finally { template.close(); }
}

/** Write only new initial state and the new profile identity, entirely on the private copy. */
function appendInitialState(copyPath: string, templatePath: string, plan: Plan, expected: readonly string[]) {
  const template = new DatabaseSync(templatePath, { readOnly: true });
  try {
    requireSaveComposition(template, plan.to);
    const nextSchema = template.prepare(schemaQuery).all();
    const nextStates = template.prepare("SELECT namespace, value FROM state ORDER BY namespace").all();
    const copy = new DatabaseSync(copyPath);
    try {
      // Publish one SQLite file. A temporary WAL must never be part of the output.
      if (copy.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode !== "delete") {
        throw Error("save_upgrade_journal_mode_invalid");
      }
      copy.exec("BEGIN IMMEDIATE");
      try {
        requireSaveComposition(copy, plan.from);
        if (JSON.stringify(copy.prepare(schemaQuery).all()) !== JSON.stringify(nextSchema)) {
          throw Error("save_upgrade_schema_incompatible");
        }
        const saved = namespaces(copy);
        if (saved.length !== expected.length || saved.some((namespace, index) => namespace !== expected[index])) {
          throw Error("save_upgrade_source_namespaces_incompatible");
        }
        const previous = new Set(saved);
        const next = new Set(nextStates.map(row => String(row.namespace)));
        if ([...previous].some(namespace => !next.has(namespace))) throw Error("save_upgrade_namespace_missing");
        const added = nextStates.filter(row => !previous.has(String(row.namespace)));
        const insert = copy.prepare("INSERT INTO state(namespace, value) VALUES (?, ?)");
        for (const row of added) insert.run(row.namespace!, row.value!);
        copy.prepare("UPDATE meta SET value = ? WHERE key = 'composition'").run(plan.to);
        copy.exec("COMMIT");
        return added.map(row => String(row.namespace));
      } catch (error) {
        copy.exec("ROLLBACK");
        throw error;
      }
    } finally { copy.close(); }
  } finally { template.close(); }
}

/** Upgrade a closed save into a fresh file. The work files stay beside the destination. */
export async function upgradeAdditiveSave(sourcePath: string, destinationPath: string, source: WorldProfile, target: WorldProfile) {
  if (!sourcePath.trim() || !destinationPath.trim() || [sourcePath, destinationPath].includes(":memory:")) {
    throw Error("save_upgrade_path_invalid");
  }
  const oldPath = resolve(sourcePath), path = resolve(destinationPath);
  const plan = planAdditiveSaveUpgrade(source, target);
  requireFreePath(path);
  const directory = mkdtempSync(join(dirname(path), ".worldseed-save-upgrade-"));
  const copyPath = join(directory, "copy.sqlite");
  const sourceTemplate = join(directory, "source-template.sqlite"), targetTemplate = join(directory, "target-template.sqlite");
  try {
    const old = new DatabaseSync(oldPath, { readOnly: true });
    try {
      requireSaveComposition(old, plan.from);
      await backup(old, copyPath);
    } finally { old.close(); }

    await checkBoot(source, sourceTemplate);
    await checkBoot(target, targetTemplate);
    const addedNamespaces = appendInitialState(copyPath, targetTemplate, plan, originalNamespaceLayout(sourceTemplate, plan));
    await checkBoot(target, copyPath);

    chmodSync(copyPath, 0o600);
    requireFreePath(path);
    try {
      // A same-filesystem link publishes atomically and never replaces a competing destination.
      linkSync(copyPath, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw Error("save_upgrade_destination_exists");
      throw error;
    }
    return { ...plan, path, addedNamespaces };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
