import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  PublicClientApplication,
  EventType,
  type EventMessage,
  type AuthenticationResult,
} from "@azure/msal-browser";
import { MsalProvider } from "@azure/msal-react";
import { fetchAuthConfig } from "@/config/runtimeConfig";
import { buildMsalConfig, clearOtherClientInteraction, isSelfServicePath } from "@/config/authConfig";
import { homeAccount, registerMsalInstance } from "@/lib/adminApi";
import App from "@/App";
import SelfServiceApp from "@/SelfServiceApp";
import "@/index.css";
import { onRedirectEvent } from "@/lib/redirectFailure";

/**
 * App bootstrap sequence:
 * 1. Fetch runtime auth config (GET /api/auth-config; the client id + tenant
 *    id pair falls back to the VITE_ENTRA_* values baked into the bundle)
 * 2. Pick the shell from the path: `/me` and `/me/…` are the self-service
 *    shell with the IDemFlow Self-Service client, every other path the admin
 *    shell with the IDemFlow client. One root MSAL instance per page load,
 *    registered for adminFetch, so backend calls carry the ID token of the
 *    audience that shell's routes check
 * 3. Initialize MSAL, pick the home-tenant account as the active one
 * 4. Render the shell
 */

// Operator remedy shown under the error; the self-service check replaces it.
let configHint =
  "Set <code>ENTRA_CLIENT_ID</code> and <code>ENTRA_TENANT_ID</code> on the backend, which hands them to this page, or <code>VITE_ENTRA_CLIENT_ID</code> and <code>VITE_ENTRA_TENANT_ID</code> at build time (see docs/setup/reference.md).";

fetchAuthConfig()
  .then(({ clientId, selfServiceClientId: configuredSelfServiceId }) => {
    // An id equal to the admin app's is refused by the backend too
    // (ownerSignInGap): it would sign owners in to the admin app.
    const selfServiceClientId =
      configuredSelfServiceId.toLowerCase() === clientId.toLowerCase() ? "" : configuredSelfServiceId;
    const selfService = isSelfServicePath(window.location.pathname);
    if (selfService && !selfServiceClientId) {
      configHint =
        "Set <code>ENTRA_SELF_SERVICE_CLIENT_ID</code> on the backend to the client id of the IDemFlow Self-Service app registration, which differs from <code>ENTRA_CLIENT_ID</code> (see docs/setup/reference.md).";
      throw new Error("Sign-in for app owners is not set up on this instance yet. Ask your identity team.");
    }

    // Both clients share one interaction flag per tab; a leftover of the
    // other one would block this client's sign-in (decision 84).
    clearOtherClientInteraction(window.sessionStorage, selfService ? clientId : selfServiceClientId);

    const msalInstance = new PublicClientApplication(buildMsalConfig(selfService));

    // Hand the instance to adminFetch so backend calls can attach this
    // client's home-tenant ID token without React context.
    registerMsalInstance(msalInstance);

    return msalInstance.initialize().then(() => {
      // The home-tenant account, not accounts[0]: connected tenants' accounts
      // share the cache and come in no guaranteed order (adminApi.ts).
      const account = homeAccount(msalInstance.getAllAccounts());
      if (account) {
        msalInstance.setActiveAccount(account);
      }

      // Listen for login success events to set the active account. The
      // root instance signs in to the home tenant only, so the payload's
      // account is the home account.
      msalInstance.addEventCallback((event: EventMessage) => {
        onRedirectEvent(event);
        if (event.eventType === EventType.LOGIN_SUCCESS && event.payload) {
          const payload = event.payload as AuthenticationResult;
          msalInstance.setActiveAccount(payload.account);
        }
      });

      // Render the shell wrapped in MsalProvider
      createRoot(document.getElementById("root")!).render(
        <StrictMode>
          <MsalProvider instance={msalInstance}>
            {selfService ? <SelfServiceApp /> : <App />}
          </MsalProvider>
        </StrictMode>
      );
    });
  })
  .catch((err) => {
    // Fatal: cannot start without auth config — show a plain error page
    document.getElementById("root")!.innerHTML = `
      <div style="font-family: system-ui, sans-serif; max-width: 520px; margin: 80px auto; padding: 24px;">
        <h1 style="font-size: 18px; color: #dc2626;">Configuration Error</h1>
        <p style="color: #525252; line-height: 1.6;">
          ${err instanceof Error ? err.message : "Failed to load authentication configuration."}
        </p>
        <p style="color: #737373; font-size: 13px; margin-top: 16px;">
          ${configHint}
        </p>
      </div>
    `;
  });
