import { useQuery } from "@tanstack/react-query";

/** Whether the backend is paused, as its last `/api/health` answer said. */
export interface InstancePause {
  /** ISO time the pause began, or null while the backend runs normally (or was never read). */
  pausedSince: string | null;
  /** The server's own time of that answer (ISO), so the 5-minute hint never depends on the browser's clock. */
  serverNow: string | null;
}

/**
 * Reads `/api/health` at load and every minute for the pause the backend
 * reports when a second process shares its data directory (ADR 0029, spec
 * decisions 17 and 26). Plain `fetch`, not adminFetch: the route is public,
 * like /api/branding. A failed read keeps the last answer.
 */
export function useInstancePause(): InstancePause {
  const { data } = useQuery({
    queryKey: ["instance-pause"],
    queryFn: async (): Promise<InstancePause> => {
      const res = await fetch("/api/health");
      if (!res.ok) throw new Error(`GET /api/health answered ${res.status}`);
      const body = (await res.json()) as { paused?: string | null; timestamp?: string };
      return { pausedSince: body.paused ?? null, serverNow: body.timestamp ?? null };
    },
    refetchInterval: 60_000,
  });
  return data ?? { pausedSince: null, serverNow: null };
}
