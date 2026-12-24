import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { WorldProfile } from "../sdk/index.ts";
import { withVectorRecall, type VectorOptions } from "./vector-world.ts";
import { readOpeningFields, composition, copySave, inspectSave, openCatalog, type Stored, visible } from "./save-manager-storage.ts";
import { upgradeManagedCopy, type UpgradeKind } from "./save-manager-upgrade.ts";

type ManagedVector = Omit<VectorOptions, "saveId" | "branchId" | "file">;
type Session = { close(): Promise<void> };

function title(text: string) {
  if (typeof text !== "string" || !text.trim() || text.length > 100 || /[\u0000-\u001f\u007f-\u009f]/.test(text))
    throw Error("save_label_invalid");
  return text.trim();
}

/** Trusted, single-player entry. The callback owns no session outside the lifetime of use(). */
export function createSaveManager<T extends Session>(
  root: string, base: WorldProfile, open: (profile: WorldProfile, file: string) => Promise<T>, vector?: ManagedVector,
) {
  const catalog = openCatalog(root);
  let active: { row: Stored; game: T } | undefined;
  let busy = false, closed = false;
  const profileFor = (saveId: string, branchId: string, profile = base) => vector ? withVectorRecall(profile, {
    ...vector, saveId, branchId, file: join(catalog.root, "memory.vectors.sqlite"),
  }) : profile;

  async function exclusive<R>(run: () => Promise<R>): Promise<R> {
    if (closed) throw Error("save_manager_closed");
    if (busy) throw Error("save_manager_busy");
    busy = true;
    try { return await run(); } finally { busy = false; }
  }
  function current() {
    if (!active) throw Error("save_session_required");
    return active;
  }
  async function activate(row: Stored, game: T) {
    const old = active;
    active = { row, game };
    if (old) {
      try { await old.game.close(); }
      catch { throw Error("save_switched_previous_cleanup_failed"); }
    }
    return visible(row);
  }

  async function start(label: string, checkpoint?: Stored) {
    const saveId = checkpoint?.saveId ?? randomUUID(), branchId = randomUUID();
    const profile = profileFor(saveId, branchId), pin = composition(profile);
    if (checkpoint && checkpoint.composition !== pin) throw Error("composition_incompatible");
    const draft = catalog.reserve();
    let game: T | undefined;
    let row: Stored;
    try {
      if (checkpoint) await copySave(catalog.path(checkpoint.key), draft.file, pin, checkpoint);
      game = await open(profile, draft.file);
      const revision = inspectSave(draft.file, pin);
      row = catalog.publish({ kind: "branch", label, saveId, branchId, parent: checkpoint?.number ?? null,
        initialRevision: revision, composition: pin, key: draft.key, digest: null });
    } catch (e) {
      try { await game?.close(); } finally { draft.discard(); }
      throw e;
    }
    return activate(row, game);
  }

  return {
    list: catalog.list,
    previousForm(fields:readonly string[]){
      for(const entry of catalog.list().reverse()){
        if(entry.number===active?.row.number || entry.kind!=="branch")continue;
        const source=catalog.get(entry.number);
        const answers=readOpeningFields(catalog.path(source.key),fields);
        if(answers)return {number:source.number,answers};
      }
      return null;
    },
    current: () => active && visible(active.row),
    last: catalog.last,
    newGame: (label: string) => exclusive(() => start(title(label))),
    load: (number: number, label?: string) => exclusive(() => {
      const checkpoint = catalog.get(number, "checkpoint");
      return start(title(label ?? checkpoint.label), checkpoint);
    }),
    // Explicitly resume the returned branch later. Opening a player session may run GM or memory jobs.
    upgrade: (number: number, source: WorldProfile, kind: UpgradeKind, label?: string) => exclusive(async () => {
      const origin = catalog.get(number);
      if (origin.number === active?.row.number) throw Error("save_upgrade_source_active");
      const name = title(label ?? origin.label), branchId = randomUUID();
      const from = profileFor(origin.saveId, origin.branchId, source);
      const target = profileFor(origin.saveId, branchId);
      const draft = catalog.reserve();
      try {
        const revision = await upgradeManagedCopy(origin, catalog.path(origin.key), draft.file, from, target, kind);
        return visible(catalog.publish({ kind: "branch", label: name, saveId: origin.saveId, branchId,
          parent: origin.number, initialRevision: revision, composition: composition(target),
          key: draft.key, digest: null }, { activate: false }));
      } catch (e) { draft.discard(); throw e; }
    }),
    resume: (number?: number) => exclusive(async () => {
      const selected = number ?? catalog.last();
      if (selected === undefined) throw Error("save_not_found");
      const row = catalog.get(selected, "branch");
      if (row.number === active?.row.number) return visible(active.row);
      const profile = profileFor(row.saveId, row.branchId);
      if (composition(profile) !== row.composition) throw Error("composition_incompatible");
      const file = catalog.path(row.key);
      if (inspectSave(file, row.composition) < row.initialRevision) throw Error("save_progress_invalid");
      const game = await open(profile, file);
      try { catalog.select(row.number); }
      catch (e) { await game.close(); throw e; }
      return activate(row, game);
    }),
    save: (name: string) => exclusive(async () => {
      const label = title(name);
      const { row } = current();
      const draft = catalog.reserve();
      try {
        const { revision, digest } = await copySave(catalog.path(row.key), draft.file, row.composition);
        return visible(catalog.publish({ kind: "checkpoint", label, parent: row.number, initialRevision: revision,
          saveId: row.saveId, branchId: row.branchId, composition: row.composition, key: draft.key, digest }));
      } catch (e) { draft.discard(); throw e; }
    }),
    remove: (number: number) => exclusive(async () => {
      if (active?.row.number === number) {
        const old = active;
        active = undefined;
        await old.game.close();
      }
      return catalog.remove(number);
    }),
    use<R>(run: (game: T) => R | Promise<R>): Promise<R> {
      return exclusive(async () => run(current().game));
    },
    async close() {
      if (closed) return;
      await exclusive(async () => {
        closed = true;
        try { await active?.game.close(); }
        finally { active = undefined; catalog.close(); }
      });
    },
  };
}
