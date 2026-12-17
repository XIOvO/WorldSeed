import type { PerceptionV1 } from "../../sdk/services/perception.ts";
import type { Actor } from "./index.ts";
import type { Cif04Profile } from "./profile04.ts";

// A single recognition flag per social target, shared by all its facets.
export type SocialChange = { targetId: string; recognized: boolean; evidenceId: string };

export function socialView(actors: Actor[], profiles: Map<string, Cif04Profile>,
  changes: (id: string) => readonly SocialChange[]): PerceptionV1 {
  const ids = new Set(actors.map(a => a.actorId));
  const baseline = new Map<string, Map<string, boolean>>();
  for (const a of actors) {
    const known = new Map<string, boolean>();
    baseline.set(a.actorId, known);
    const links = new Map(profiles.get(a.actorId)?.social.map(l => [l.entryId, l.recognition]));
    for (const e of a.entries) {
      if (e.kind !== "social" || e.targetId === "player") continue;
      ids.add(e.targetId);
      const mode = links.get(e.id);
      if (!mode) continue;
      if (known.has(e.targetId) && known.get(e.targetId) !== (mode === "known")) throw Error("social_recognition_conflict");
      known.set(e.targetId, mode === "known");
    }
  }
  const aliases = new Map([...ids].map((id, i) => [id, "未识别者·" + (i + 1)]));
  const labels = new Set(aliases.values());
  if ([...ids].some(id => labels.has(id))) throw Error("perception_label_collision");
  return { view(observerId) {
    const known = new Map(baseline.get(observerId));
    for (const row of changes(observerId)) known.set(row.targetId, row.recognized);
    const recognizes = (id: string) => id === observerId || known.get(id) === true;
    function label(id: string) {
      if (recognizes(id) || labels.has(id)) return id;
      const alias = aliases.get(id);
      if (!alias) throw Error("perception_unknown_actor");
      return alias;
    }
    return { recognizes, label, evidence(record) {
      if (!record.audience.includes(observerId)) throw Error("perception_not_witnessed");
      const copy = structuredClone(record);
      copy.audience = copy.audience.map(label);
      copy.participants = copy.participants.map(p => p.kind === "actor" ? { ...p, actorId: label(p.actorId) } : p);
      const p = copy.payload;
      if (p && typeof p === "object" && !Array.isArray(p)) {
        for (const key of ["speaker", "character", "actor", "companion"]) {
          const value = p[key];
          if (typeof value === "string") p[key] = label(value);
        }
        if (Array.isArray(p.audience)) p.audience = copy.audience.slice();
      }
      return copy;
    } };
  } };
}
