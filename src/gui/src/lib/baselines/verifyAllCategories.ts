import { POSTURE_CATALOG } from "@/lib/baselines/postureCatalog";
import {
  applyOverridesToPosture,
  type PostureOverrides,
} from "@/lib/baselines/postureOverrides";
import { applyCaGovernanceToPosture } from "@/lib/baselines/caGovernanceInjector";
import { verifyPosture } from "@/lib/baselines/verifyPosture";
import { getErrorMessage } from "@/lib/errors";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type { BaselineVerifyResult } from "@/types/baselines";
import type { CaTenantGovernance } from "@/types/caGovernance";

/** One category's outcome of a full-catalog verify */
export interface UnifiedCategoryDriftEntry {
  /** Always populated — even on error so the UI knows which category is broken */
  categoryId: string;
  postureId: string;
  /** Populated on success */
  result: BaselineVerifyResult | null;
  /** Mapped error message — populated when the verify itself failed */
  errorMessage?: string;
}

/** What a full-catalog verify needs besides the Graph binding */
export interface VerifyAllCategoriesInput {
  /** Effective map (see resolveActivePostures): category id → posture id */
  activePostureIds: Record<string, string>;
  /** Sparse admin overrides for one posture, `{}` when none are stored */
  overridesFor: (categoryId: string, postureId: string) => PostureOverrides;
  /** Conditional Access governance config of the tenant being verified */
  caConfig: CaTenantGovernance;
}

/**
 * Verify the active posture of EVERY category against one tenant.
 *
 * The engine behind the Drift Overview and the backend's scheduled drift
 * report — one function, so a mail can never report a different desired
 * state than the page the admin opens from it.
 *
 * Each verify runs against the *effective* posture: the shipped
 * recommendation deep-merged with admin overrides, then the tenant's CA
 * governance config injected. Both are cheap no-ops when nothing is
 * configured. The CA injector is separate because its resources share
 * one graphEndpoint, which the override merger deliberately skips.
 *
 * Failure isolation: categories run in parallel and independently. One
 * that errors out (missing scope, unknown posture id) lands in
 * `errorMessage` and does not stop the others from reporting. The result
 * is parallel to `POSTURE_CATALOG`.
 */
export async function verifyAllCategories(
  graphFetch: GraphFetch,
  { activePostureIds, overridesFor, caConfig }: VerifyAllCategoriesInput,
): Promise<UnifiedCategoryDriftEntry[]> {
  return Promise.all(
    POSTURE_CATALOG.map(async (category) => {
      const postureId =
        activePostureIds[category.id] ?? category.defaultPostureId;
      const posture = category.postures.find((p) => p.id === postureId);
      if (!posture) {
        return {
          categoryId: category.id,
          postureId,
          result: null,
          errorMessage: `Posture "${postureId}" not found in catalog.`,
        } satisfies UnifiedCategoryDriftEntry;
      }
      const effectivePosture = applyCaGovernanceToPosture(
        applyOverridesToPosture(posture, overridesFor(category.id, posture.id)),
        caConfig,
      );
      try {
        const result = await verifyPosture(graphFetch, category, effectivePosture);
        return {
          categoryId: category.id,
          postureId,
          result,
        } satisfies UnifiedCategoryDriftEntry;
      } catch (err) {
        return {
          categoryId: category.id,
          postureId,
          result: null,
          errorMessage: getErrorMessage(err),
        } satisfies UnifiedCategoryDriftEntry;
      }
    }),
  );
}
