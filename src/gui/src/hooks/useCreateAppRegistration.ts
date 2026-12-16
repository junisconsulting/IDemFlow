import { useCallback } from "react";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useLifecycleNotification } from "@/hooks/useLifecycleNotification";
import { awaitServicePrincipal, createServicePrincipal } from "@/hooks/useApiPermissionActions";
import { getErrorMessage } from "@/lib/errors";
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
  /** Object ID of the service principal (Enterprise App); null when its creation failed */
  servicePrincipalId: string | null;
  /** Why the service principal could not be created; null when it was */
  servicePrincipalError: string | null;
}

/**
 * Hook for creating a new App Registration with owners and notification email.
 *
 * Steps:
 * 1. POST /applications — create the app registration
 * 2. POST /servicePrincipals — create the Enterprise App in the home tenant,
 *    which the Entra admin center does too; without it nobody can sign in to the app
 * 3. POST /applications/{id}/owners/$ref and /servicePrincipals/{id}/owners/$ref —
 *    assign each owner to both objects
 * 4. POST /api/apps/notify-created — owner notification through the central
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

      // ── Step 2: Create the service principal ────────────────────────
      // A failure must not hide the app that already exists: the caller
      // warns instead, and the admin can add the Enterprise App by hand.
      // The owner adds below need it readable, so wait for replication.
      let servicePrincipalId: string | null = null;
      let servicePrincipalError: string | null = null;
      try {
        servicePrincipalId = await createServicePrincipal(graphFetch, appId);
        await awaitServicePrincipal(graphFetch, servicePrincipalId);
      } catch (err) {
        servicePrincipalError = getErrorMessage(err);
      }

      // ── Step 3: Add owners to the application and the service principal ──
      // Entra keeps the two owner lists apart: an owner of the application is
      // not an owner of its Enterprise App, which then lists no owner and
      // mails nobody when it is deleted.
      const ownerTargets = servicePrincipalId
        ? [`/applications/${objectId}`, `/servicePrincipals/${servicePrincipalId}`]
        : [`/applications/${objectId}`];
      for (const owner of input.owners) {
        for (const target of ownerTargets) {
          try {
            await graphFetch(`${target}/owners/$ref`, {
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
      }

      // ── Step 4: Owner notification via the central mail pipeline ────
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

      return { objectId, appId, displayName, portalUrl, tenantId, servicePrincipalId, servicePrincipalError };
    },
    [graphFetch, postLifecycleNotification]
  );

  return { createAppRegistration };
}
