import { afterEach, describe, expect, it, vi } from "vitest";
import { EventType, InteractionType } from "@azure/msal-browser";
import type { EventMessage } from "@azure/msal-browser";
import { noteRedirectScopes, onRedirectEvent, redirectFailureToast } from "@/lib/redirectFailure";

describe("redirectFailureToast", () => {
  it("says the permission was not granted and names the scope a refused consent asked for", () => {
    // Seen in DEV 2026-12-04/05: Cancel on the consent page, or "Need admin approval" for a Cloud Device Administrator.
    const t = redirectFailureToast("access_denied", "Device.ReadWrite.All");
    expect(t.title).toBe("The permission was not granted");
    expect(t.description).toContain("(Device.ReadWrite.All)");
    expect(t.description).toContain("Need admin approval");
  });

  it("says sign-in did not complete for any other error, and without a noted scope", () => {
    const t = redirectFailureToast("interaction_required", null);
    expect(t.title).toBe("Sign-in did not complete");
    expect(t.description).toContain("(interaction_required)");
    expect(t.description).not.toContain("()");
  });
});

describe("onRedirectEvent", () => {
  afterEach(() => vi.unstubAllGlobals());
  const event = (eventType: EventMessage["eventType"], errorCode?: string) =>
    ({ eventType, interactionType: InteractionType.Redirect, payload: null, error: errorCode ? { errorCode } : null, timestamp: 0 }) as unknown as EventMessage;

  it("keeps the noted scopes when a second redirect fails to start, and takes them on Entra's return", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { setItem: (k: string, v: string) => store.set(k, v), getItem: (k: string) => store.get(k) ?? null, removeItem: (k: string) => store.delete(k) });
    noteRedirectScopes(["Device.ReadWrite.All"]);

    onRedirectEvent(event(EventType.ACQUIRE_TOKEN_FAILURE, "interaction_in_progress"));
    expect(store.size).toBe(1);

    onRedirectEvent(event(EventType.HANDLE_REDIRECT_START));
    onRedirectEvent(event(EventType.ACQUIRE_TOKEN_FAILURE, "access_denied"));
    onRedirectEvent(event(EventType.HANDLE_REDIRECT_END));
    expect(store.size).toBe(0);
  });
});
