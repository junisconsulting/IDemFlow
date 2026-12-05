import { useEffect, useState } from "react";

/**
 * Shows how old the currently displayed table snapshot is ("Updated 5 min
 * ago"). The list pages load once per session and are only patched in
 * place after IDemFlow's own changes, so the admin needs a visible signal
 * of when the data was last read from the tenant — the Refresh button next
 * to this label re-reads everything.
 */
export function DataAge({ updatedAt }: { updatedAt: number }) {
  // Re-render once a minute so the label keeps up without any data change
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // 0 = no successful fetch yet (first load still running)
  if (!updatedAt) return null;

  const mins = Math.floor((now - updatedAt) / 60_000);
  const label =
    mins < 1
      ? "just now"
      : mins < 60
        ? `${mins} min ago`
        : `${Math.floor(mins / 60)} h ago`;

  return (
    <span className="whitespace-nowrap text-xs text-muted-foreground">
      Updated {label}
    </span>
  );
}
