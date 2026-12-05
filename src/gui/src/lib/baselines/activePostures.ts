import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";

/**
 * Map shape: { [categoryId]: postureId }. Categories without an entry
 * fall back to the category's `defaultPostureId`.
 */
export type ActivePostureMap = Record<string, string>;

/**
 * Compute the effective active-posture map by overlaying persisted
 * choices on top of catalog defaults. Pure so the browser hook and the
 * backend's scheduled drift report resolve the SAME posture per category
 * from the same stored map — the report must never check a different
 * desired state than the Drift Overview shows.
 */
export function resolveActivePostures(stored: ActivePostureMap): ActivePostureMap {
  const result: ActivePostureMap = { ...stored };
  for (const category of POSTURE_CATALOG) {
    if (!result[category.id]) {
      result[category.id] = category.defaultPostureId;
      continue;
    }
    // Persisted posture id might point to a posture that has since been
    // removed from the catalog (e.g. across a code update). Fall back
    // to the category default in that case.
    const exists = category.postures.some(
      (p) => p.id === result[category.id],
    );
    if (!exists) result[category.id] = category.defaultPostureId;
  }
  return result;
}
