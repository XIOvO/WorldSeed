import { playerLayout } from "./cif-store.ts";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { boot } from "../host/boot.ts";
import type { WorldProfile } from "../sdk/index.ts";
import { planAdditiveSaveUpgrade, requireSaveComposition } from "./save-upgrade-preview.ts";
import { publishSave, requireFreePath } from "./save-publication.ts";

type Plan = ReturnType<typeof planAdditiveSaveUpgrade>;

async function checkBoot(profile: WorldProfile, path: string, storage?: string) {
  const layout = storage ? playerLayout(profile) : undefined;
  if (layout?.id !== storage) throw Error("storage_incompatible");
  const host = await boot(profile, path, layout);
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
  requireFreePath(path, "save_upgrade_destination_exists");
  const directory = mkdtempSync(join(dirname(path), ".worldseed-save-upgrade-"));
  const copyPath = join(directory, "copy.sqlite");
  const sourceTemplate = join(directory, "source-template.sqlite"), targetTemplate = join(directory, "target-template.sqlite");
  try {
    const old = new DatabaseSync(oldPath, { readOnly: true });
    try {
      requireSaveComposition(old, plan.from);
      await backup(old, copyPath);
    } finally { old.close(); }

    const staged = new DatabaseSync(copyPath, { readOnly: true });
    let storage: string | undefined;
    try {
      const marker = staged.prepare("SELECT value FROM meta WHERE key='storage'").get();
      if (marker) storage = String(marker.value);
    } finally { staged.close(); }
    await checkBoot(source, sourceTemplate, storage);
    await checkBoot(target, targetTemplate, storage);
    const addedNamespaces = appendInitialState(copyPath, targetTemplate, plan, originalNamespaceLayout(sourceTemplate, plan));
    await checkBoot(target, copyPath, storage);

    chmodSync(copyPath, 0o600);
    await publishSave(copyPath, path, "save_upgrade_destination_exists");
    return { ...plan, path, addedNamespaces };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
