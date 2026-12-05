import { createColumnHelper } from "@tanstack/react-table";
import { KeyRound, FileBadge, Link2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { federatedSubjectLabel } from "@/lib/apps/credentials";
import type { AppCredential, CredentialStatus } from "@/types/appRegistration";

const columnHelper = createColumnHelper<AppCredential>();

/** Icon and label per credential type. */
const TYPE_CONFIG: Record<
  AppCredential["type"],
  { label: string; icon: typeof KeyRound }
> = {
  Secret: { label: "Client secret", icon: KeyRound },
  Certificate: { label: "Certificate", icon: FileBadge },
  FederatedIdentity: { label: "Federated", icon: Link2 },
};

/** Badge styling per expiry status. */
const STATUS_CONFIG: Record<CredentialStatus, { label: string; className: string }> =
  {
    active: {
      label: "Active",
      className:
        "bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-700",
    },
    expiring: {
      label: "Expires soon",
      className:
        "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700",
    },
    expired: {
      label: "Expired",
      className:
        "bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-900/30 dark:text-rose-300 dark:border-rose-700",
    },
  };

/** Date only — the time of day is never what an admin acts on here. */
function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toISOString().slice(0, 10);
}

export const credentialColumns = [
  columnHelper.accessor("type", {
    header: "Type",
    meta: { displayName: "Type" },
    cell: ({ getValue }) => {
      const { label, icon: Icon } = TYPE_CONFIG[getValue()];
      return (
        <span className="flex items-center gap-1.5 text-sm">
          <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {label}
        </span>
      );
    },
  }),

  columnHelper.accessor("displayName", {
    header: "Name",
    meta: { displayName: "Name" },
    cell: ({ getValue, row }) => {
      const c = row.original;
      // For a federated credential the subject is the interesting half: it
      // names the external workload that can obtain a token as this principal,
      // which the credential's own name often does not.
      const workload = c.subject ? federatedSubjectLabel(c.subject) : null;
      return (
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">
            {getValue() || "—"}
          </span>
          {c.type === "FederatedIdentity" && (
            <span className="truncate text-xs text-muted-foreground">
              {workload ?? c.subject}
            </span>
          )}
          {c.type === "Secret" && c.hint && (
            <span className="font-mono text-xs text-muted-foreground">
              {c.hint}…
            </span>
          )}
        </div>
      );
    },
  }),

  columnHelper.accessor("expiryDateTime", {
    header: "Expires",
    meta: { displayName: "Expires" },
    cell: ({ getValue, row }) =>
      row.original.type === "FederatedIdentity" ? (
        // Not a blank cell by omission: a federated credential genuinely never
        // expires, and an empty date invites the reader to assume unknown.
        <span className="text-xs text-muted-foreground">Never expires</span>
      ) : (
        <span className="text-sm">{formatDate(getValue())}</span>
      ),
  }),

  columnHelper.accessor("status", {
    header: "Status",
    meta: { displayName: "Status" },
    cell: ({ getValue }) => {
      const { label, className } = STATUS_CONFIG[getValue()];
      return <Badge className={`${className} text-xs`}>{label}</Badge>;
    },
  }),
];
