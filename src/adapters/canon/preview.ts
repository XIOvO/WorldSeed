import type { DatabaseSync } from "node:sqlite";

export interface Preview {
  source: string;
  route: string;
  through: string; // inclusive source locator, never a game timestamp
  actor: string;
  grants: { source: string; actor: string; fact: string }[];
  target?: string;
}

/** Offline authoring check. Callers supply the audience decisions; this is not a game permission API. */
export function previewKnowledge(db: DatabaseSync, view: Preview) {
  const { source, route, through, actor, grants, target } = view;
  const cutoff = db.prepare(`
    SELECT s.ordinal FROM segment s JOIN knowledge_source k ON k.source=s.source
    WHERE k.source=? AND k.route=? AND s.locator=? AND EXISTS
      (SELECT 1 FROM entity WHERE id=? AND kind='person')
  `).get(source, route, through, actor);
  if (!cutoff || !Array.isArray(grants))
    throw Error("invalid_preview");

  const granted = grants.filter(g => g.source === source && g.actor === actor && typeof g.fact === "string")
    .map(g => g.fact);
  // Participants grant no knowledge. All evidence must be available before exposing a summary.
  const facts = db.prepare(`
    SELECT f.id,f.kind,f.subject,f.predicate,f.object,f.attributed_to,f.summary
    FROM fact f JOIN fact_evidence e ON (e.source,e.fact_id)=(f.source,f.id)
    JOIN segment s ON (s.source,s.locator)=(e.source,e.locator)
    WHERE f.source=? AND f.review='verified'
      AND f.id IN (SELECT value FROM json_each(?))
      AND (f.scope!='private' OR f.attributed_to=?)
    GROUP BY f.source,f.id
    HAVING max(s.ordinal)<=? AND max(e.role='contradiction')=0
    ORDER BY f.id
  `).all(source, JSON.stringify(granted), actor, cutoff.ordinal);

  // Return only style notes, never quotes, private thoughts or the original plot outcome.
  const styles = target === undefined ? [] : db.prepare(`
    SELECT c.id,c.style FROM corpus_sample c
    JOIN segment s ON (s.source,s.locator)=(c.source,c.locator)
    WHERE c.source=? AND c.actor=? AND c.target=? AND c.mode='speech'
      AND c.review='verified' AND s.ordinal<=?
    ORDER BY s.ordinal,c.id
  `).all(source, actor, target, cutoff.ordinal);
  return { facts, styles };
}
