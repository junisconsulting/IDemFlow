import { useEffect } from "react";
import { toast } from "sonner";
import { EventType } from "@azure/msal-browser";
import type { AuthError, EventMessage } from "@azure/msal-browser";

/**
 * A write that needs a scope the admin has not consented to redirects to Entra and reloads the page,
 * so the action is lost. When Entra refuses (consent declined, or "Need admin approval" for an admin
 * who may not consent), the return used to show nothing (backlog B71). This keeps the refusal and
 * the scopes asked for, and the shell says that the action did not run.
 */

const SCOPES_KEY = "idemflow.redirect-scopes";
let pending: { title: string; description: string } | null = null;
let handlingReturn = false;

/** Before a token redirect: remember the scopes it asks for, so a refused return can name them. */
export function noteRedirectScopes(scopes: string[]): void {
  try {
    sessionStorage.setItem(SCOPES_KEY, scopes.join(" "));
  } catch {
    // No session storage: the message then names no scope.
  }
}

/** The toast for a refused token redirect. Exported for unit testing. */
export function redirectFailureToast(errorCode: string, scopes: string | null): { title: string; description: string } {
  const asked = scopes ? ` (${scopes})` : "";
  // A read can redirect too, so neither text claims the admin started an action.
  return errorCode === "access_denied" || errorCode === "consent_required"
    ? {
        title: "The permission was not granted",
        description: `IDemFlow did not get the permission it needs${asked}, so what needed it did not run: the consent was declined, or only an administrator may grant it ("Need admin approval"). Ask an administrator who may grant consent, then try again.`,
      }
    : {
        title: "Sign-in did not complete",
        description: `Signing in for the permission IDemFlow needs${asked} did not complete (${errorCode}), so what needed it did not run. Try again.`,
      };
}

/** MSAL event callback (main.tsx): keep a refused redirect's message until a shell can show it. */
export function onRedirectEvent(event: EventMessage): void {
  if (event.eventType === EventType.HANDLE_REDIRECT_START) handlingReturn = true;
  if (event.eventType === EventType.HANDLE_REDIRECT_END) handlingReturn = false;
  // Only the return from Entra: a second redirect that fails to start (interaction_in_progress)
  // while the first navigates away must not drop the first one's scopes.
  if (!handlingReturn) return;
  if (event.eventType !== EventType.ACQUIRE_TOKEN_FAILURE && event.eventType !== EventType.ACQUIRE_TOKEN_SUCCESS) return;
  let scopes: string | null = null;
  try {
    scopes = sessionStorage.getItem(SCOPES_KEY);
    sessionStorage.removeItem(SCOPES_KEY);
  } catch {
    // No session storage: nothing was noted.
  }
  if (event.eventType === EventType.ACQUIRE_TOKEN_FAILURE) {
    pending = redirectFailureToast((event.error as AuthError | null)?.errorCode ?? "unknown", scopes);
  }
}

/**
 * Show a kept refusal once. Called by a component that renders the Toaster: its effect runs after
 * the Toaster's own, which subscribes to toasts, and MSAL handles the redirect before the shell mounts.
 */
export function useRedirectFailureToast(): void {
  useEffect(() => {
    if (!pending) return;
    toast.error(pending.title, { description: pending.description, duration: Infinity });
    pending = null;
  }, []);
}
