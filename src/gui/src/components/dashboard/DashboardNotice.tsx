import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import type { Cause, SourceKey } from "@/lib/dashboard/tiles";

/**
 * The one notice of the start page (spec dashboard-priorities, decision 25):
 * one line per cause that kept a check from running completely, "Try again"
 * only for a failed read, a sign-in link for T0 Protection's Azure part.
 * Nothing when every check ran.
 */
export function DashboardNotice({ causes, onRetry }: { causes: Cause[]; onRetry: (source: SourceKey) => void }) {
  if (causes.length === 0) return null;
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
      <p className="font-medium">
        {causes.length} {causes.length === 1 ? "check" : "checks"} did not run completely
      </p>
      <ul className="mt-2 space-y-1.5">
        {causes.map((c) => (
          <li key={c.reason} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <span className="text-xs">{c.reason}</span>
            <span className="flex shrink-0 items-center gap-2">
              {c.signIn && (
                <Link to={c.signIn} className="text-xs font-medium underline underline-offset-4">
                  Sign in on T0 Protection
                </Link>
              )}
              {c.retry && (
                <Button variant="outline" size="sm" className="h-7" onClick={() => onRetry(c.retry!)}>
                  Try again
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
