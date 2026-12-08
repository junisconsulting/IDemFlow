import { useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useLifecycleNotification } from "@/hooks/useLifecycleNotification";
import { APP_WRITE_SCOPES } from "@/config/authConfig";
import { getAuthConfig } from "@/config/runtimeConfig";
import { getEntraAppRegistrationUrl } from "@/lib/urls";
import type { OwnerCandidate } from "@/hooks/useOwnerSearch";

/** Input for creating a new App Registration */
export interface CreateAppRegistrationInput {
  /** Purpose / short name — becomes the displayName */
  purpose: string;
  /** Description of what the app does */
  description: string;
  /** Owners to assign */
  owners: OwnerCandidate[];
  /** Optional key-value tags */
  tags: { key: string; value: string }[];
  /** CMDB reference, trimmed; empty = not sent */
  serviceManagementReference: string;
}

/** Result of a successful App Registration creation */
export interface CreateAppRegistrationResult {
  /** Application object ID */
  objectId: string;
  /** Client / Application ID */
  appId: string;
  /** Display name */
  displayName: string;
  /** Direct link to the App Registration in the Entra portal */
  portalUrl: string;
  /** Tenant ID */
  tenantId: string;
}

/**
 * Hook for creating a new App Registration with owners and notification email.
 *
 * Steps:
 * 1. POST /applications — create the app registration
 * 2. POST /applications/{id}/owners/$ref — assign each owner
 * 3. POST /api/apps/notify-created — owner notification through the central
 *    backend mail pipeline (app-created template, branding, contact block)
 */
export function useCreateAppRegistration() {
  const graphFetch = useGraphFetch();
  const { postLifecycleNotification } = useLifecycleNotification();

  const createAppRegistration = useCallback(
    async (
      input: CreateAppRegistrationInput
    ): Promise<CreateAppRegistrationResult> => {
      const { tenantId } = getAuthConfig();

      // Format tags as "key:value" strings (Graph API tags are string arrays)
      const tagStrings = input.tags
        .filter((t) => t.key.trim() && t.value.trim())
        .map((t) => `${t.key.trim()}:${t.value.trim()}`);

      // ── Step 1: Create the application ──────────────────────────────
      const createResponse = await graphFetch("/applications", {
        method: "POST",
        scopes: APP_WRITE_SCOPES,
        body: JSON.stringify({
          displayName: input.purpose,
          notes: input.description,
          tags: tagStrings,
          signInAudience: "AzureADMyOrg",
          // Graph's rule is 1–1024 characters, so an empty field is left out.
          ...(input.serviceManagementReference
            ? { serviceManagementReference: input.serviceManagementReference }
            : {}),
        }),
      });
      const app = await createResponse.json();
      const objectId: string = app.id;
      const appId: string = app.appId;
      const displayName: string = app.displayName;
      const portalUrl = getEntraAppRegistrationUrl(appId);

      // ── Step 2: Add owners ──────────────────────────────────────────
      for (const owner of input.owners) {
        try {
          await graphFetch(`/applications/${objectId}/owners/$ref`, {
            method: "POST",
            scopes: APP_WRITE_SCOPES,
            body: JSON.stringify({
              "@odata.id": `https://graph.microsoft.com/v1.0/directoryObjects/${owner.id}`,
            }),
          });
        } catch {
          // Continue with remaining owners if one fails
          // (e.g., the creating user is auto-added as owner and adding them again would 409)
        }
      }

      // ── Step 3: Owner notification via the central mail pipeline ────
      if (input.owners.length > 0) {
        try {
          await postLifecycleNotification("/api/apps/notify-created", {
            actionType: "created",
            app: {
              id: objectId,
              appId,
              displayName,
              description: input.description,
              tags: tagStrings,
            },
            owners: input.owners.map((o) => ({
              id: o.id,
              displayName: o.displayName,
              userPrincipalName: o.userPrincipalName,
              mail: o.mail ?? null,
            })),
          });
        } catch {
          // Non-critical: app was created, just the mail failed
        }
      }

      return { objectId, appId, displayName, portalUrl, tenantId };
    },
    [graphFetch, postLifecycleNotification]
  );

  return { createAppRegistration };
}
