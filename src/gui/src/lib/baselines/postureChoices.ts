/**
 * Whether the instance's posture choices — the active posture per category
 * and the admin customisations, both in posture-overrides.json — have been
 * read, and what that means for fixing drift.
 *
 * Unknown is never "none": while either read is pending or has failed, the
 * verify engine falls back to the uncustomised postures. Drift computed on
 * that basis is not the instance's drift, and applying it would write shipped defaults over the tenant's
 * customised configuration — so every apply path holds until both are known.
 */

/** One hook's read of the posture store. */
export interface PostureChoicesRead {
  /** The backend answered and the hook shows its answer. */
  known: boolean;
  /** The read has not finished yet. */
  isLoading: boolean;
}

/** The one-line notice verify-only views show when a read failed. */
export const POSTURE_CHOICES_UNREADABLE =
  "This instance's baseline choices (active postures and customisations) could not be read, so drift is shown against the uncustomised postures. Fixing is held until they can be read — reload the page.";

/** True when a read has finished without an answer — the notice case, not the loading case. */
export function postureChoicesUnreadable(reads: PostureChoicesRead[]): boolean {
  return reads.some((r) => !r.known && !r.isLoading);
}

/**
 * True once every read has finished — known, or definitively unreadable. Verify
 * waits for this: a run on "still reading" measures the uncustomised postures
 * and would be replaced moments later.
 */
export function postureChoicesSettled(reads: PostureChoicesRead[]): boolean {
  return !reads.some((r) => r.isLoading);
}

/**
 * Why an apply must wait, or null when it may run. `verifiedOnKnownChoices`
 * is false for a verify result computed before the choices were known: it
 * stays wrong after they arrive, so it has to be checked again first.
 */
export function postureChoicesHold(
  reads: PostureChoicesRead[],
  verifiedOnKnownChoices = true,
): string | null {
  if (postureChoicesUnreadable(reads)) return POSTURE_CHOICES_UNREADABLE;
  if (reads.some((r) => !r.known)) return "Reading this instance's baseline choices…";
  if (!verifiedOnKnownChoices) {
    return "This result was checked before the instance's baseline choices were read. Check again first.";
  }
  return null;
}
