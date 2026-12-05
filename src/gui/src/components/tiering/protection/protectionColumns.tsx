import { createColumnHelper } from "@tanstack/react-table";
import { AppWindow, Bot, User, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { TierBadge } from "@/components/tiering/TierBadge";
import type { Check, ProtectionObjectKind, ProtectionRow } from "@/lib/tiering/t0Protection";

const columnHelper = createColumnHelper<ProtectionRow>();

const KIND = {
  group: { icon: Users, label: "Group" },
  user: { icon: User, label: "Admin account" },
  application: { icon: AppWindow, label: "App registration" },
  servicePrincipal: { icon: Bot, label: "Service principal" },
} satisfies Record<ProtectionObjectKind, { icon: typeof User; label: string }>;

/**
 * One protection cell. Unknown and not applicable show their reason (decisions 33, 74); a
 * missing Hard Deletion Protection on a T1 account is a hint, so it reads amber rather than
 * red (decision 30).
 */
function CheckCell({ check, hint }: { check: Check | null; hint?: boolean }) {
  if (check === null) return <span className="text-sm text-muted-foreground" title="Does not apply to applications and service principals">—</span>;
  if (check.state === "yes")
    return <Badge className="border-green-300 bg-green-100 text-green-800 dark:border-green-700 dark:bg-green-900/30 dark:text-green-300">Yes</Badge>;
  if (check.state === "no")
    return hint ? (
      <Badge className="border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-300">No (hint)</Badge>
    ) : (
      <Badge className="border-red-300 bg-red-100 text-red-800 dark:border-red-700 dark:bg-red-900/30 dark:text-red-300">No</Badge>
    );
  return (
    <div className="space-y-1">
      <Badge variant="outline">{check.state === "unknown" ? "Unknown" : "Not applicable"}</Badge>
      <p className="max-w-56 text-xs text-muted-foreground">{check.reason}</p>
    </div>
  );
}

/** Columns of the T0 Protection table: what, why listed, the two protections, and what to do. */
export const protectionColumns = [
  columnHelper.accessor((r) => r.displayName ?? r.id, {
    id: "object",
    header: "Object",
    meta: { displayName: "Object" },
    cell: ({ row }) => {
      const r = row.original;
      const { icon: Icon, label } = KIND[r.kind];
      return (
        <div className="flex items-start gap-2">
          <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label={label} />
          <div className="min-w-0">
            <p className="text-sm font-medium">{r.displayName ?? `${label} (name unreadable)`}</p>
            <p className="truncate text-xs text-muted-foreground">
              {label}
              {r.subtitle ? ` · ${r.subtitle}` : r.displayName === null ? ` · ${r.id}` : ""}
            </p>
          </div>
        </div>
      );
    },
  }),
  columnHelper.accessor("tier", {
    header: "Tier",
    meta: { displayName: "Tier" },
    cell: ({ getValue }) => <TierBadge tier={getValue()} />,
  }),
  columnHelper.display({
    id: "listedBecause",
    header: "Listed because",
    cell: ({ row }) => (
      <ul className="space-y-0.5 text-xs">
        {row.original.listedBecause.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
    ),
  }),
  columnHelper.display({
    id: "roleAssignment",
    header: "Protected by role assignment",
    cell: ({ row }) => <CheckCell check={row.original.roleAssignment} />,
  }),
  columnHelper.display({
    id: "hardDeletion",
    header: "Hard Deletion Protection",
    cell: ({ row }) => <CheckCell check={row.original.hardDeletion} hint={row.original.hints.length > 0} />,
  }),
  columnHelper.display({
    id: "findings",
    header: "What to do",
    cell: ({ row }) => (
      <ul className="max-w-md space-y-1 text-xs">
        {row.original.findings.map((f) => (
          <li key={f} className="text-red-800 dark:text-red-300">
            {f}
          </li>
        ))}
        {row.original.hints.map((h) => (
          <li key={h} className="text-muted-foreground">
            {h}
          </li>
        ))}
      </ul>
    ),
  }),
];
