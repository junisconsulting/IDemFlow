import { formatDateTime } from "@/lib/dateUtils";

/**
 * What the pause banner says (ADR 0029). The backend pauses jobs and saving
 * when a second process shares its data directory, or when it cannot write its
 * heartbeat there; `/api/health` then reports since when.
 */

/** The banner's first sentence; covers both causes (spec decision 32). */
export const PAUSE_SENTENCE =
  "IDemFlow has paused jobs and saving: it is running more than once on this data directory, or cannot write there. The server log says which.";

/** Why a save button is held while paused: the backend's own refusal sentence (spec decisions 26, 27). */
export const SAVE_PAUSED_SENTENCE =
  "IDemFlow cannot save right now: it is starting, or it is running more than once on this data directory. Try again in a minute.";

/** Added once the pause outlasts an update (spec decision 19). */
export const SCALE_BACK_HINT =
  "This is no longer an update: the plan probably runs several instances. Scale it back to one.";

/** An update's container switch is over well within this; a longer pause is a scaled-out plan. */
const SCALE_BACK_AFTER_MS = 5 * 60_000;

/**
 * The banner's sentences for a pause that began at `pausedSince` (the ISO time
 * `/api/health` reports), as read at `now`: the pause sentence, since when and
 * that lists can be incomplete (decision 18), and after 5 minutes the
 * scale-back hint (decision 19).
 */
export function pauseBannerLines(pausedSince: string, now: Date): string[] {
  const lines = [
    PAUSE_SENTENCE,
    `Paused since ${formatDateTime(pausedSince)}. Lists can be incomplete meanwhile.`,
  ];
  if (now.getTime() - new Date(pausedSince).getTime() >= SCALE_BACK_AFTER_MS) lines.push(SCALE_BACK_HINT);
  return lines;
}
