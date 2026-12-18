import type { DomainDriftSeverity } from "@/components/baselines/DomainDriftBanner";
import type { T0Protection } from "@/lib/tiering/t0Protection";

const object = (n: number) => (n === 1 ? "object" : "objects");

/**
 * T0 Protection's banner: title and severity, no counts (the task list carries them, spec
 * t0-protection-tasks decision 22). While any source is still being read it says so at severity
 * info (decision 94), so it never calls the list protected before every source is in. Then an
 * open takeover path is critical, a missing Hard Deletion Protection on a T0 object alone a
 * warning, as are unknowns and unread sources (decision 21).
 */
export function protectionBanner(p: T0Protection): { title: string; severity: DomainDriftSeverity } {
  if (p.notes.some((n) => n.pending)) return { title: "Still reading — results are not complete yet", severity: "info" };
  const withoutRoleProtection = p.rows.filter((r) => r.roleAssignment?.state === "no").length;
  if (withoutRoleProtection > 0)
    return { title: `${withoutRoleProtection} ${object(withoutRoleProtection)} without protection by role assignment`, severity: "critical" };
  const withoutHardDeletion = p.rows.filter((r) => r.tier === "t0" && r.hardDeletion.state === "no").length;
  if (withoutHardDeletion > 0)
    return { title: `${withoutHardDeletion} T0 ${object(withoutHardDeletion)} without Hard Deletion Protection`, severity: "warning" };
  const unknown = p.rows.some((r) => r.roleAssignment?.state === "unknown" || r.hardDeletion.state === "unknown");
  if (unknown || p.notes.length > 0) return { title: "No findings among what could be read", severity: "warning" };
  return { title: "Every listed T0 object is protected", severity: "ok" };
}
