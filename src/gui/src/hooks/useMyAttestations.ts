import { useQuery } from "@tanstack/react-query";
import { adminFetch, refusalMessage } from "@/lib/adminApi";
import type { AttestationAnswerValue, MyAttestationsResponse } from "@/types/appAttestation";

/**
 * The apps the signed-in user is asked about, across every running App Owner
 * Attestation campaign. Any home-tenant user, guests included, may call it
 * through IDemFlow Self-Service — the backend's /api/me gate checks the
 * Self-Service ID token adminFetch attaches, no app role. A refusal
 * ("not set up on this instance") comes back in the backend's own words for
 * the page to show; the user is one person, so the key needs no tenant.
 */
export function useMyAttestations() {
  return useQuery({
    queryKey: ["my-app-attestations"],
    queryFn: async (): Promise<MyAttestationsResponse> => {
      const res = await adminFetch("/api/me/app-attestation");
      if (!res.ok) throw new Error(await refusalMessage(res));
      return (await res.json()) as MyAttestationsResponse;
    },
  });
}

/**
 * The waits before each repeat of a 409 after the owner's PATCH, about 20 s in
 * all: live in DEV the backend once still read the old state 7 s after it.
 */
const REPLICATION_WAITS_MS = [2000, 3000, 5000, 10000];

/**
 * Record an owner's answer for one app. The backend checks live that the
 * caller still owns the app and that its state matches the answer, so the
 * page changes the app in Entra first; a refusal throws with the backend's
 * sentence ("Deactivate it first", "not an owner any more").
 *
 * `afterPatch`: the page has just changed the app's state. The backend reads
 * `isDisabled` with its own identity, and Entra may not have replicated the
 * owner's PATCH there yet — so a 409 (state does not match) is retried up to
 * four times, after the waits above, before it is shown. Nothing else is retried.
 */
export async function postAttestationAnswer(
  body: { automationId: string; appObjectId: string; answer: AttestationAnswerValue },
  afterPatch = false,
): Promise<void> {
  for (let retry = 0; ; retry++) {
    const res = await adminFetch("/api/me/app-attestation/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return;
    if (res.status !== 409 || !afterPatch || retry === REPLICATION_WAITS_MS.length) throw new Error(await refusalMessage(res));
    await new Promise((resolve) => setTimeout(resolve, REPLICATION_WAITS_MS[retry]));
  }
}
