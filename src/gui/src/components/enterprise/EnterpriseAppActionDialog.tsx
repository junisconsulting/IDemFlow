/**
 * Confirmation for one Enterprise Apps row action: it says what changes and
 * for whom before anything is written. "Require assignment" reads the live
 * assignment count first; Delete states how the app can come back.
 *
 * A page-level singleton driven by `{ app, action }`; confirming closes it and
 * leaves the write to the page, whose row shows the spinner.
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Copy, Loader2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { readAssignedPrincipalCount, type EnterpriseAppWrite } from "@/hooks/useEnterpriseAppActions";
import { assignmentCountSummary } from "@/lib/apps/enterpriseAppActions";
import { appTypeLabel } from "@/lib/apps/appType";
import type { EnterpriseApp } from "@/types/enterpriseApp";

/** Title, confirm button and success wording per action. */
export const ACTION_TEXT: Record<EnterpriseAppWrite, { title: string; confirm: string; done: string }> = {
  requireAssignment: { title: "Require assignment?", confirm: "Require assignment", done: "now requires assignment" },
  stopRequiringAssignment: {
    title: "Stop requiring assignment?",
    confirm: "Stop requiring assignment",
    done: "no longer requires assignment",
  },
  hide: { title: "Hide from users?", confirm: "Hide", done: "is hidden from users" },
  show: { title: "Show to users?", confirm: "Show", done: "is shown to users" },
  disable: { title: "Disable app?", confirm: "Disable", done: "is disabled" },
  enable: { title: "Enable app?", confirm: "Enable", done: "is enabled" },
  delete: { title: "Delete app?", confirm: "Delete", done: "is deleted (recoverable for 30 days via PowerShell)" },
};

/** The app's name, type and app id — the identity card every dialog opens with. */
export function AppIdentity({ app }: { app: EnterpriseApp }) {
  return (
    <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
      <p className="font-medium break-all">{app.displayName}</p>
      <p className="text-xs text-muted-foreground">
        {appTypeLabel(app.appType)} · Application ID <span className="font-mono">{app.appId}</span>
      </p>
    </div>
  );
}

/**
 * What a delete does and how to undo it (decision 12), shared by Delete and
 * Delete & notify owners so the two cannot drift apart.
 */
export function DeleteConsequences({ app }: { app: EnterpriseApp }) {
  const command = `Restore-MgDirectoryDeletedItem -DirectoryObjectId ${app.id}`;

  /** Copy the restore command; a refused clipboard says so instead of failing silently. */
  const copy = () =>
    navigator.clipboard.writeText(command).then(
      () => toast.success("Restore command copied"),
      () => toast.error("Could not copy — select the command and copy it by hand.")
    );

  return (
    <div className="space-y-3 text-sm">
      <Alert variant="destructive">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>Every user and every application using this app loses access at once.</AlertDescription>
      </Alert>
      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          The service principal stays in the recycle bin for 30 days, but the Entra admin center does NOT show it
          there. It can be restored only with PowerShell (Microsoft.Graph module):
        </li>
      </ul>
      <div className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
        <code className="flex-1 break-all font-mono text-xs">{command}</code>
        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={copy} aria-label="Copy restore command">
          <Copy className="h-3.5 w-3.5" />
        </Button>
      </div>
      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          Conditional Access and token policies do not come back on restore; whether assignments and consents come
          back is not documented.
        </li>
        <li>
          A third-party app can be created again by the next consent. To block it for good, use Disable instead.
        </li>
      </ul>
    </div>
  );
}

/**
 * Live assignment count for "Require assignment" (decisions 8, 9).
 * `undefined` while reading, `null` when the read failed — never shown as 0.
 */
function AssignmentCount({ app, onSettled }: { app: EnterpriseApp; onSettled: (settled: boolean) => void }) {
  const graphFetch = useGraphFetch();
  const [count, setCount] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    setCount(undefined);
    onSettled(false);
    readAssignedPrincipalCount(graphFetch, app.id)
      .then(
        (n) => !cancelled && setCount(n),
        () => !cancelled && setCount(null)
      )
      .finally(() => !cancelled && onSettled(true));
    return () => {
      cancelled = true;
    };
  }, [app.id, graphFetch, onSettled]);

  if (count === undefined) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Reading the assignments…
      </p>
    );
  }
  const summary = assignmentCountSummary(count);
  if (summary.severity === "danger") {
    return (
      <Alert variant="destructive">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription>{summary.text}</AlertDescription>
      </Alert>
    );
  }
  return (
    <p className={`text-sm ${summary.severity === "unknown" ? "font-medium text-amber-600" : ""}`}>{summary.text}</p>
  );
}

/** What the action changes and for whom, per action (decisions 8, 10, 11, 12). */
function ActionBody({ app, action, onSettled }: { app: EnterpriseApp; action: EnterpriseAppWrite; onSettled: (settled: boolean) => void }) {
  switch (action) {
    case "requireAssignment":
      return (
        <div className="space-y-3 text-sm">
          <AssignmentCount app={app} onSettled={onSettled} />
          <p className="text-muted-foreground">
            Every user AND every application calling this app app-only without an assignment loses access at once
            (Global Administrators excepted). Users can no longer consent to the app themselves.
          </p>
        </div>
      );
    case "stopRequiringAssignment":
      return <p className="text-sm text-muted-foreground">Every user in the tenant can then sign in to this app.</p>;
    case "hide":
      return <p className="text-sm text-muted-foreground">Users no longer see this app in My Apps; sign-in still works.</p>;
    case "show":
      return <p className="text-sm text-muted-foreground">Assigned users see this app in My Apps again.</p>;
    case "disable":
      return (
        <p className="text-sm text-muted-foreground">
          The app can no longer get tokens in this tenant — for users and app-only callers alike. Enable reverses it;
          the configuration is kept.
        </p>
      );
    case "enable":
      return <p className="text-sm text-muted-foreground">The app can get tokens in this tenant again.</p>;
    case "delete":
      return <DeleteConsequences app={app} />;
  }
}

interface EnterpriseAppActionDialogProps {
  /** Null closes the dialog */
  target: { app: EnterpriseApp; action: EnterpriseAppWrite } | null;
  onOpenChange: (open: boolean) => void;
  /** Runs the write; the dialog closes right away. */
  onConfirm: (app: EnterpriseApp, action: EnterpriseAppWrite) => void;
}

/** Confirmation dialog for every single-write row action. */
export function EnterpriseAppActionDialog({ target, onOpenChange, onConfirm }: EnterpriseAppActionDialogProps) {
  // Confirm waits for the live assignment count, so nobody confirms unseen;
  // false from the first render (the page remounts the dialog per target).
  const [settled, setSettled] = useState(false);
  if (!target) return null;
  const { app, action } = target;
  const text = ACTION_TEXT[action];
  const destructive = action === "delete" || action === "disable" || action === "requireAssignment";
  const holding = action === "requireAssignment" && !settled;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
          <DialogDescription>This changes the enterprise app in Microsoft Entra.</DialogDescription>
        </DialogHeader>
        <AppIdentity app={app} />
        <ActionBody app={app} action={action} onSettled={setSettled} />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            disabled={holding}
            onClick={() => {
              onConfirm(app, action);
              onOpenChange(false);
            }}
          >
            {text.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
