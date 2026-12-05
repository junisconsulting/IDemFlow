import type { DomainDriftBannerCounts, DomainDriftSeverity } from "@/components/baselines/DomainDriftBanner";
import type { T0Protection } from "@/lib/tiering/t0Protection";

/**
 * T0 Protection's banner: title, severity and counts. While any source is still being read it
 * says so at severity info (decision 94), so it never calls the list protected before every
 * source is in; then findings are critical, unknowns and unread sources a warning.
 */
export function protectionBanner(p: T0Protection): {
  title: string;
  severity: DomainDriftSeverity;
  counts: DomainDriftBannerCounts;
} {
  const withFindings = p.rows.filter((r) => r.findings.length > 0).length;
  // Rows without a finding whose state is not fully known; a row is counted once.
  const unknownRows = p.rows.filter(
    (r) => r.findings.length === 0 && (r.roleAssignment?.state === "unknown" || r.hardDeletion.state === "unknown"),
  ).length;
  const gaps = p.notes.filter((n) => !n.pending).length + unknownRows;
  const counts = { matches: p.rows.length - withFindings - unknownRows, drift: withFindings, errors: gaps };
  if (p.notes.some((n) => n.pending)) return { title: "Still reading — results are not complete yet", severity: "info", counts };
  if (withFindings > 0)
    return { title: `${withFindings} T0-relevant object${withFindings === 1 ? "" : "s"} with findings`, severity: "critical", counts };
  if (gaps > 0) return { title: "No findings among what could be read", severity: "warning", counts };
  return { title: "Every listed T0 object is protected", severity: "ok", counts };
}
