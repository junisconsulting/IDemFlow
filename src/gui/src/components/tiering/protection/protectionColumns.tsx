import { useState } from "react";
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

const RED = "border-red-300 bg-red-100 text-red-800 dark:border-red-700 dark:bg-red-900/30 dark:text-red-300";
const AMBER = "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-300";

/**
 * One protection cell. Unknown and not applicable show their reason (decisions 33, 74). A missing
 * protection by role assignment is red: a takeover path is open. A missing Hard Deletion
 * Protection is amber (spec t0-protection-tasks, decision 18), and on a T1 account only a hint.
 */
function CheckCell({ check, tone, hint }: { check: Check | null; tone: "red" | "amber"; hint?: boolean }) {
  if (check === null) return <span className="text-sm text-muted-foreground" title="Does not apply to applications and service principals">—</span>;
  if (check.state === "yes")
    return <Badge className="border-green-300 bg-green-100 text-green-800 dark:border-green-700 dark:bg-green-900/30 dark:text-green-300">Yes</Badge>;
  if (check.state === "no") return <Badge className={tone === "red" ? RED : AMBER}>{hint ? "No (hint)" : "No"}</Badge>;
  return (
    <div className="space-y-1">
      <Badge variant="outline">{check.state === "unknown" ? "Unknown" : "Not applicable"}</Badge>
      <p className="max-w-56 text-xs text-muted-foreground">{check.reason}</p>
    </div>
  );
}

/** Up to three reasons in full; more show two and "+K more", which expands the row's list (decision 19). */
function ListedBecause({ reasons }: { reasons: string[] }) {
  const [open, setOpen] = useState(false);
  const shown = open || reasons.length <= 3 ? reasons : reasons.slice(0, 2);
  return (
    <div className="text-xs">
      <ul className="space-y-0.5">
        {shown.map((b) => (
          <li key={b}>{b}</li>
        ))}
      </ul>
      {shown.length < reasons.length && (
        <button type="button" className="mt-0.5 font-medium text-primary underline-offset-2 hover:underline" onClick={() => setOpen(true)}>
          +{reasons.length - shown.length} more
        </button>
      )}
    </div>
  );
}

/** Columns of the T0 Protection table: what, why listed, and the two protections; what to do is in the task list above it. */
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
    cell: ({ row }) => <ListedBecause reasons={row.original.listedBecause} />,
  }),
  columnHelper.display({
    id: "roleAssignment",
    header: "Protected by role assignment",
    cell: ({ row }) => <CheckCell check={row.original.roleAssignment} tone="red" />,
  }),
  columnHelper.display({
    id: "hardDeletion",
    header: "Hard Deletion Protection",
    cell: ({ row }) => <CheckCell check={row.original.hardDeletion} tone="amber" hint={row.original.tier === "t1"} />,
  }),
];
