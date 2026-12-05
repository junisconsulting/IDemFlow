/**
 * Throttling arithmetic shared by every Graph caller.
 *
 * Its own module, free of MSAL, because graphBatch needs it and graphBatch
 * also runs in the backend bundle (Permission Watch), which must not contain
 * a browser dependency (build-server.mjs refuses one).
 */

/**
 * Longest single wait worth sitting out behind a spinner. A longer
 * Retry-After is surfaced as the 429 right away ("too many requests, wait a
 * moment"), which the admin can act on — a silent multi-minute hang is not.
 * Shared with graphBatch, whose sub-requests are throttled one by one.
 */
export const MAX_THROTTLE_WAIT_MS = 30_000;

/**
 * Wait before retry `attempt` (0-based) of a throttled request.
 *
 * Microsoft's guidance: wait the `Retry-After` seconds, else back off
 * exponentially. Graph lists Retry-After in its Access-Control-Expose-Headers
 * (checked live 2026-09-24 — a 2021 Microsoft Q&A still says otherwise), so
 * browser code can read it. A missing, unparsable or zero value falls back to
 * 1 s, 2 s, 4 s, each + up to 1 s jitter — zero would fire every retry at once
 * at a service that is already throttling. Exported for the unit test.
 */
export function throttleDelayMs(retryAfter: string | null, attempt: number): number {
  const seconds = Number(retryAfter?.trim() || NaN);
  if (seconds > 0) return seconds * 1000;
  return 1000 * 2 ** attempt + Math.random() * 1000;
}
