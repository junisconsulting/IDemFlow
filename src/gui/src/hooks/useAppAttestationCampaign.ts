import { useQuery } from "@tanstack/react-query";
import { adminFetch } from "@/lib/adminApi";
import type { AppAttestationCampaignResponse } from "@/types/appAttestation";

/**
 * The running App Owner Attestation campaign of one job, as stored by the
 * backend. Admin-gated: the owner data was read with the instance's own
 * identity, so only IDemFlow administrators may see it. `lastRunAt` is part
 * of the key, so a finished run (Run Now included) re-reads the campaign
 * while the previous one stays on screen — only the same job's: another
 * job's campaign is never shown as this one's.
 */
export function useAppAttestationCampaign(automationId: string, lastRunAt: string | null) {
  return useQuery({
    queryKey: ["app-attestation-campaign", automationId, lastRunAt],
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[1] === automationId ? previous : undefined),
    queryFn: async (): Promise<AppAttestationCampaignResponse> => {
      const res = await adminFetch(`/api/automations/${encodeURIComponent(automationId)}/campaign`);
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `The backend answered HTTP ${res.status}.`);
      }
      return (await res.json()) as AppAttestationCampaignResponse;
    },
  });
}
