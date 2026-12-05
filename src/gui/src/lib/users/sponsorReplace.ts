/**
 * Plan "make `newId` this guest's only sponsor" against the LIVE sponsor list.
 *
 * IDemFlow keeps one sponsor per guest, but Entra allows several (the portal
 * and the invitation API can both set them), so a replacement removes the
 * others.
 * It may only remove sponsors the admin was shown: a live sponsor outside
 * `shownIds` — added elsewhere since the list loaded — aborts the replacement
 * before any write (null), instead of being deleted unseen.
 */
export function planSponsorReplace(
  liveIds: readonly string[],
  shownIds: readonly string[],
  newId: string
): { add: boolean; remove: string[] } | null {
  const shown = new Set(shownIds);
  const others = liveIds.filter((id) => id !== newId);
  if (others.some((id) => !shown.has(id))) return null;
  return { add: !liveIds.includes(newId), remove: others };
}
