import { upgradeCifSave } from "./cif-store-upgrade.ts";
import type { WorldProfile } from "../sdk/index.ts";
import { withUnifiedStory } from "../worlds/story-world.ts";
import { composition, inspectSave, type Stored, verifySource } from "./save-manager-storage.ts";
import { upgradeAdditiveSave } from "./save-upgrade.ts";
import { upgradeStorySave } from "./story-save-upgrade.ts";

export type UpgradeKind = "additive" | "unified-story" | "cif-rows";

/** Only trusted application code supplies profiles. A save cannot select or load migration code. */
export async function upgradeManagedCopy(
  row: Stored, file: string, destination: string, source: WorldProfile, target: WorldProfile, kind: UpgradeKind,
) {
  if (row.composition !== composition(source)) throw Error("save_upgrade_source_mismatch");
  const expected = composition(target);
  const revision = await verifySource(file, row);
  switch (kind) {
    case "cif-rows":
      if (composition(source) !== expected) throw Error("save_upgrade_target_mismatch");
      await upgradeCifSave(file, destination, source);
      break;
    case "additive":
      await upgradeAdditiveSave(file, destination, source, target);
      break;
    case "unified-story":
      if (composition(withUnifiedStory(source)) !== expected) throw Error("save_upgrade_target_mismatch");
      await upgradeStorySave(file, destination, source);
      break;
    default:
      throw Error("save_upgrade_unknown");
  }
  if (inspectSave(destination, expected, true) !== revision || await verifySource(file, row) !== revision)
    throw Error("save_upgrade_revision_changed");
  return revision;
}
