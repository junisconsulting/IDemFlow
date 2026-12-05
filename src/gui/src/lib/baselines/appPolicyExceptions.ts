/**
 * What the Application Policies category shows below its verify result as
 * information, never as drift (spec application-policies, decisions 20–22):
 * the custom app management policies with the apps they are assigned to,
 * and the custom-security-attribute exemptions of the default policy.
 *
 * Read in the browser only, with the admin's delegated token: `appliesTo`
 * needs Application.Read.All, which the drift report's identity does not hold.
 */
import { fetchAllPages, type GraphFetchFn } from "@/lib/graphHelpers";

/** Policy.Read.All lists the policies, Application.Read.All their assigned apps (Microsoft's appliesTo page). */
export const APP_POLICY_EXCEPTION_SCOPES = ["Policy.Read.All", "Application.Read.All"];

/** One custom app management policy with what it is assigned to. */
export interface CustomAppPolicy {
  id: string;
  /** null when Graph names none: the UI shows "(no name)" with the id as secondary text. */
  displayName: string | null;
  isEnabled: boolean;
  /** The policy's restrictions as Graph returns them: shown as they are, not compared with the default. */
  restrictions: unknown;
  /** Applications and service principals the policy applies to; the count is how many were read across all pages. */
  appliesTo: Array<{ id: string; displayName: string | null; kind: "application" | "service principal" }>;
}

/** One restriction of the default policy that exempts objects through custom security attributes. */
export interface DefaultPolicyExemption {
  /** Where the restriction sits, e.g. `applicationRestrictions.passwordCredentials[passwordAddition]` */
  restriction: string;
  excludeActors: unknown;
}

type Json = Record<string, unknown>;
/** True for a plain JSON object (not an array, not null). */
const isPlain = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Read every custom app management policy and the objects each applies to.
 * Any failed read fails the whole result: a partial list would read as
 * "no other exceptions".
 */
export async function readCustomAppPolicies(graphFetch: GraphFetchFn, betaBase: string): Promise<CustomAppPolicy[]> {
  const policies = await fetchAllPages<Json>(graphFetch, `${betaBase}/policies/appManagementPolicies`, APP_POLICY_EXCEPTION_SCOPES);
  return Promise.all(
    policies.map(async (p) => {
      const id = String(p.id);
      const objects = await fetchAllPages<Json>(
        graphFetch,
        `${betaBase}/policies/appManagementPolicies/${encodeURIComponent(id)}/appliesTo?$select=id,displayName`,
        APP_POLICY_EXCEPTION_SCOPES,
      );
      return {
        id,
        displayName: typeof p.displayName === "string" && p.displayName !== "" ? p.displayName : null,
        isEnabled: p.isEnabled === true,
        restrictions: p.restrictions ?? null,
        appliesTo: objects.map((o) => ({
          id: String(o.id),
          displayName: typeof o.displayName === "string" && o.displayName !== "" ? o.displayName : null,
          kind: o["@odata.type"] === "#microsoft.graph.servicePrincipal" ? "service principal" : "application",
        })),
      };
    }),
  );
}

/** Every restriction of the default policy that carries `excludeActors`. */
export function defaultPolicyExemptions(defaultPolicy: unknown): DefaultPolicyExemption[] {
  const out: DefaultPolicyExemption[] = [];
  if (!isPlain(defaultPolicy)) return out;
  for (const side of ["applicationRestrictions", "servicePrincipalRestrictions"]) {
    const restrictions = defaultPolicy[side];
    if (!isPlain(restrictions)) continue;
    for (const [key, group] of Object.entries(restrictions)) {
      if (Array.isArray(group)) {
        for (const e of group) {
          if (isPlain(e) && e.excludeActors != null) {
            out.push({ restriction: `${side}.${key}[${String(e.restrictionType)}]`, excludeActors: e.excludeActors });
          }
        }
      } else if (isPlain(group)) {
        for (const [name, e] of Object.entries(group)) {
          if (isPlain(e) && e.excludeActors != null) out.push({ restriction: `${side}.${key}.${name}`, excludeActors: e.excludeActors });
        }
      }
    }
  }
  return out;
}
