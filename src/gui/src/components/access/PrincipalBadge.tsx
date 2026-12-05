import { User, Boxes, Cpu } from "lucide-react";
import type { AccessPrincipal, PrincipalKind } from "@/types/access";

/** Icon, label and colour per principal kind. */
const KIND_STYLE: Record<
  PrincipalKind,
  { label: string; icon: typeof User; className: string }
> = {
  user: {
    label: "User",
    icon: User,
    className:
      "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
  },
  servicePrincipal: {
    label: "Application",
    icon: Boxes,
    className:
      "border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-800 dark:bg-violet-900/30 dark:text-violet-300",
  },
  managedIdentity: {
    label: "Managed identity",
    icon: Cpu,
    className:
      "border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-800 dark:bg-teal-900/30 dark:text-teal-300",
  },
};

/**
 * The kind of a principal, as a badge.
 *
 * The analyzer's picker draws from two Graph collections at once, so a bare
 * display name would not say whether "Contoso Backup" is a person or an
 * application — and the answer changes which sections the result even has.
 */
export function PrincipalKindBadge({ kind }: { kind: PrincipalKind }) {
  const { label, icon: Icon, className } = KIND_STYLE[kind];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${className}`}
    >
      <Icon className="h-3 w-3" />
      {label}
    </span>
  );
}

/** Render helper for AsyncSearchCombobox's `itemBadge` prop. */
export function renderPrincipalKindBadge(principal: AccessPrincipal) {
  return <PrincipalKindBadge kind={principal.kind} />;
}

/**
 * The identifier worth showing under a principal's name: a user's UPN, an
 * application's client id. Both are what an admin would recognise, and an
 * application's display name is not unique on its own (UX rule 1).
 */
export function principalSubtitle(principal: AccessPrincipal): string {
  return principal.userPrincipalName ?? principal.appId ?? "";
}
