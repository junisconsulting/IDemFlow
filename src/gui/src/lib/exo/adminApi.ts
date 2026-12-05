/**
 * Exchange Online Admin API access for the Access Analyzer's Exchange
 * plane. Read-only: enumerate management role assignments, never mutate.
 *
 * Two things make this different from the Graph and ARM planes:
 *
 * 1. THIRD token audience. Exchange Online is its own resource
 *    (outlook.office365.com, delegated permission Exchange.Manage), so the
 *    token is acquired separately. Like ARM — and unlike Graph — interaction
 *    uses acquireTokenPopup, never a redirect: a redirect would discard the
 *    in-flight analysis, and a missing admin consent would loop the page.
 *
 * 2. BACKEND RELAY. The Admin API sends no CORS headers, so the browser cannot
 *    call it directly. The token is acquired here and forwarded to our own
 *    /api/exo/invoke proxy, which relays the call. The proxy enforces a
 *    read-only cmdlet allowlist server-side, and sits behind the backend's
 *    sign-in gate: the IDemFlow ID token travels on X-IdemFlow-Id-Token
 *    (adminFetch), the Exchange token stays on Authorization.
 */

import { InteractionRequiredAuthError } from "@azure/msal-browser";
import { EXCHANGE_ADMIN_SCOPES } from "@/config/authConfig";
import { adminFetch } from "@/lib/adminApi";
import type { ActiveTenantSession } from "@/contexts/TenantContext";

/** Error carrying the HTTP status of a failed Exchange Admin API call. */
export class ExchangeApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** Exchange's own reason (body or x-ms-diagnostics), kept separate so a
     *  mapped message can append it instead of discarding it. */
    public readonly detail: string | null = null,
  ) {
    super(message);
    this.name = "ExchangeApiError";
  }
}

/**
 * Pull the human-readable message out of an Exchange error payload. The Admin
 * API returns JSON like {"error":{"message":"..."}} but is not guaranteed to,
 * so fall back to a trimmed snippet of whatever came back.
 */
function extractExchangeMessage(detail: unknown): string | null {
  if (typeof detail !== "string" || !detail) return null;
  try {
    const parsed = JSON.parse(detail) as {
      error?: { message?: string };
      message?: string;
    };
    const message = parsed.error?.message ?? parsed.message;
    if (message) return message.slice(0, 300);
  } catch {
    // Not JSON — fall through to the raw snippet.
  }
  return detail.slice(0, 300);
}

/**
 * Acquire a delegated token for the Exchange Online resource.
 *
 * `interactive: false` makes a missing consent fail instead of prompting. Used
 * where Exchange data is an ENRICHMENT rather than the answer — popping an
 * Exchange sign-in dialog in the middle of analyzing an application, to put a
 * name next to an id, is disproportionate to what it buys. Once an admin has
 * consented Exchange.Manage on the app registration the silent path succeeds
 * and the distinction never shows.
 */
async function acquireExchangeToken(
  session: ActiveTenantSession,
  interactive = true,
): Promise<string> {
  const { account, instance } = session;
  if (!account) {
    throw new Error(
      `Not signed in to "${session.tenant.displayName}". Open the Tenants page to connect this tenant.`,
    );
  }
  try {
    const res = await instance.acquireTokenSilent({
      scopes: EXCHANGE_ADMIN_SCOPES,
      account,
    });
    return res.accessToken;
  } catch (error) {
    if (error instanceof InteractionRequiredAuthError) {
      if (!interactive) throw error;
      const res = await instance.acquireTokenPopup({
        scopes: EXCHANGE_ADMIN_SCOPES,
        account,
      });
      return res.accessToken;
    }
    throw error;
  }
}

/**
 * Invoke one read-only Exchange cmdlet through the backend proxy.
 *
 * The cmdlet name is validated against the allowlist on the SERVER — this
 * client-side call is a convenience wrapper, not the security boundary.
 */
export async function invokeExoCmdlet<T>(
  session: ActiveTenantSession,
  cmdlet: string,
  parameters: Record<string, unknown> = {},
  options: { interactive?: boolean } = {},
): Promise<T[]> {
  const token = await acquireExchangeToken(session, options.interactive ?? true);
  const tenantId = session.account?.tenantId || session.tenant.id;

  const response = await adminFetch("/api/exo/invoke", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      tenantId,
      cmdlet,
      parameters,
      // Delegated calls route by the signed-in admin's UPN.
      anchorMailbox: session.account?.username,
    }),
  });

  const body = await response.json().catch(() => null);
  // IDemFlow's own gate refused, not Exchange: a plain Error with the gate's
  // sentence, so mapExchangeError never reads it as a consent or RBAC gap.
  if (!response.ok && body?.gate === true) throw new Error(body.error);
  if (!response.ok) {
    const base =
      (body && (body.error as string)) ||
      `Exchange Admin API returned HTTP ${response.status}.`;
    // Exchange's own message is the actionable part (e.g. "the object couldn't
    // be found" for a principal with no Exchange recipient) — surface it
    // instead of swallowing it behind a bare status.
    const detail = extractExchangeMessage(body?.detail);
    throw new ExchangeApiError(
      response.status,
      detail ? `${base} ${detail}` : base,
      detail,
    );
  }
  return (body?.value ?? []) as T[];
}
