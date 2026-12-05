import { useHomeAccount } from "@/hooks/useHomeAccount";

/**
 * Whether the signed-in admin may reach the IDemFlow instance settings.
 *
 * The claim half of the backend's admin rule (auth-gate.cjs) — this hook only
 * decides what the UI shows. Everything it guards is enforced server-side, so
 * a stale or hand-edited claim buys nothing.
 *
 *   1. app role `IDemFlow.Admin` on the home-tenant app registration
 *   2. an ACTIVE Global Administrator assignment (bootstrap / lockout escape)
 *
 * The backend additionally requires the admin group's id in the `groups` claim
 * next to the role (a role assigned directly to a user, or to any other group,
 * does not count there). The UI does not know that group id, so such a user
 * sees Settings, and its reads and writes state the backend's refusal. There
 * is deliberately no Operator counterpart: every store view states its own
 * refusal instead.
 *
 * Claims are read from the HOME-tenant account specifically (`useHomeAccount`), not
 * from `accounts[0]`: every MSAL client shares one sessionStorage cache, so a
 * connected-tenant account or the other shell's can be first in that list. Same
 * selection as adminFetch, so the UI and the token it sends judge the same identity.
 */

/** App role value — mirrored in auth-gate.cjs. */
export const IDEMFLOW_ADMIN_ROLE = "IDemFlow.Admin";

/** Entra built-in role template id of Global Administrator. */
const GLOBAL_ADMIN_ROLE_TEMPLATE_ID = "62e90394-69f5-4237-9190-012177145e10";

export function useIsIdemflowAdmin(): boolean {
  const claims = useHomeAccount()?.idTokenClaims as
    | { roles?: string[]; wids?: string[] }
    | undefined;
  return (
    !!claims?.roles?.includes(IDEMFLOW_ADMIN_ROLE) ||
    !!claims?.wids?.includes(GLOBAL_ADMIN_ROLE_TEMPLATE_ID)
  );
}
