import type { ReactNode } from "react";

/**
 * One labelled fact in an expanded-row detail panel — a muted label above
 * the value. Shared by the domain tables (SCIM, App Proxy, …) so their
 * detail panels keep the same typography.
 */
export function DetailField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-sm font-semibold text-muted-foreground">{label}</p>
      <div className="text-sm">{children}</div>
    </div>
  );
}
