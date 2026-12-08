import { AlertTriangle } from "lucide-react";
import { useInstancePause } from "@/hooks/useInstancePause";
import { pauseBannerLines } from "@/lib/instancePause";
import { cn } from "@/lib/utils";

/**
 * The amber banner shown while the backend has paused jobs and saving because
 * a second process shares its data directory (ADR 0029, spec decisions 17–19).
 * Renders nothing while the backend runs normally.
 */
export function PauseBanner({ className }: { className?: string }) {
  const { pausedSince, serverNow } = useInstancePause();
  if (!pausedSince) return null;
  return (
    <div
      role="status"
      className={cn(
        "flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300",
        className,
      )}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="space-y-1">
        {pauseBannerLines(pausedSince, new Date(serverNow ?? pausedSince)).map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    </div>
  );
}
