export type LifeOptions = {
  locations: string[];
  items: string[];
  actors: { name: string; key: string; location: string }[];
};
export class LifePlanError extends Error {}
function reject(): never {
  throw new LifePlanError("请核对开局地点、生活设定及关系证据，证据须逐字摘自原始档案并包含角色姓名。");
}
function value(v: unknown, max: number, required = false) {
  if (v == null && !required) return "";
  if (
    typeof v !== "string" ||
    v.length > max ||
    /[\x00-\x09\x0b-\x1f\x7f]/.test(v) ||
    (required && !v.trim())
  )
    return reject();
  return v.trim();
}
function row(v: unknown) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return reject();
  return v as Record<string, unknown>;
}
export function lifePlan(raw: unknown, options: LifeOptions, sources: string[]) {
  const plan = row(raw);
  const location = value(plan.location, 160, true);
  if (!options.locations.includes(location)) reject();
  const home = value(plan.home, 160),
    item = value(plan.item, 48);
  if ((home && !options.locations.includes(home)) || (item && !options.items.includes(item))) reject();
  const life = { identity: value(plan.identity, 120), home, routine: value(plan.routine, 400), item };
  const links = plan.relationships ?? [];
  if (!Array.isArray(links) || links.length > options.actors.length) reject();
  const seen = new Set<string>();
  const relationships = links.map((input) => {
    const r = row(input);
    const actor = options.actors.find((a) => a.name === r.actor);
    const evidence = value(r.evidence, 400, true);
    if (
      !actor ||
      seen.has(actor.name) ||
      typeof r.contact !== "boolean" ||
      !sources.some((s) => s.includes(evidence)) ||
      ![actor.name, actor.name.slice(-2)].some((name) => evidence.includes(name))
    )
      return reject();
    seen.add(actor.name);
    return {
      actor: actor.name,
      evidence,
      relation: value(r.relation, 100, true),
      shared: value(r.shared, 400),
      impression: value(r.impression, 180),
      contact: r.contact,
    };
  });
  return { location, ...life, relationships };
}
export function attachLife(raw: unknown, options: LifeOptions, answers: Record<string, string>) {
  const { location, relationships, ...life } = lifePlan(raw, options, Object.values(answers));
  answers["opening-location"] = location;
  answers["opening-life"] = JSON.stringify(life);
  for (const link of relationships) {
    const actor = options.actors.find((a) => a.name === link.actor)!;
    // Evidence is private and may contain unrelated details. Persist only approved actor knowledge.
    answers[actor.key] = JSON.stringify({
      actor: actor.name,
      relation: link.relation,
      shared: link.shared,
      impression: link.impression,
      contact: link.contact,
    });
  }
  return { date:answers["start-date"],contacts: relationships.filter((r) => r.contact).map((r) => r.actor), item: life.item };
}
