/**
 * The single place that decides how "alphabetically" is implemented across
 * the app (issue #17's instruction to pick one layer, once, rather than
 * reconcile per page): in memory, with `localeCompare`, never a Postgres
 * `ORDER BY`. Postgres collation and `localeCompare` don't necessarily agree
 * on accents, case, or punctuation -- the same shape of hazard #50 found
 * between two clocks reading the same thing two different ways, except here
 * it would be two sort orders. `/friends` sorts by `displayName()`, a
 * computed fallback rather than a column, so it has to run in memory
 * regardless; keeping `/groups` on the same layer means there is one
 * mechanism to reason about instead of two that quietly disagree at the
 * edges.
 *
 * `sensitivity: "base"` so casing and accents order the way a person expects
 * rather than by code point (an accented letter sorting after "z", or "Zoe"
 * sorting before "ally").
 */
export function sortByName<T>(items: T[], getName: (item: T) => string): T[] {
  return [...items].sort((a, b) => getName(a).localeCompare(getName(b), undefined, { sensitivity: "base" }));
}
