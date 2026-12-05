/**
 * Tenant documentation diagrams (visuals spec 14–19, ADR 0019): SVG drawn by
 * code from the model, deterministic (same input, same bytes; no dates, no
 * counts that change by themselves), tenant text only in escaped text nodes.
 * The backend measures text with Roboto's metrics and rasterises the parts to
 * PNG; this module has no I/O and no dependency.
 */

import { applyNames, buildModel, type DiagramNames } from "@/lib/baselines/tenantDocumentation/diagrams/caModel";
import { layoutCaPolicy, type DiagramParts } from "@/lib/baselines/tenantDocumentation/diagrams/caLayout";
import { renderCrossTenant } from "@/lib/baselines/tenantDocumentation/diagrams/crossTenant";
import type { MeasureText } from "@/lib/baselines/tenantDocumentation/diagrams/svg";

export type { CaRef, CaRefKind, DiagramName, DiagramNames } from "@/lib/baselines/tenantDocumentation/diagrams/caModel";
export type { DiagramParts } from "@/lib/baselines/tenantDocumentation/diagrams/caLayout";
export type { MeasureText } from "@/lib/baselines/tenantDocumentation/diagrams/svg";
export { caPolicyRefs } from "@/lib/baselines/tenantDocumentation/diagrams/caModel";
export { DIAGRAM_WIDTH } from "@/lib/baselines/tenantDocumentation/diagrams/caLayout";
export { crossTenantTable } from "@/lib/baselines/tenantDocumentation/diagrams/crossTenant";
export { statusBadgeFileName, statusBadgeSvg } from "@/lib/baselines/tenantDocumentation/diagrams/badge";

/** What to draw: one Conditional Access policy with its names, or the cross-tenant defaults. */
export type DiagramSpec =
  | { kind: "ca-policy"; policy: unknown; names: DiagramNames }
  | { kind: "cross-tenant"; policy: unknown };

/** Draw one diagram; throws on input the layout cannot handle (the caller marks it failed, visuals spec 26). */
export function renderTenantDocDiagram(spec: DiagramSpec, measure: MeasureText): DiagramParts {
  if (spec.kind === "cross-tenant") return renderCrossTenant(spec.policy, measure);
  return layoutCaPolicy(applyNames(buildModel(spec.policy), spec.names), measure);
}
