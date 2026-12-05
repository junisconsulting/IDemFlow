/**
 * Idempotent seed fixtures for integration tests — desired-state style,
 * dogfooding the product principle: ensure the fixture exists, never
 * duplicate it, never fail because it already exists.
 *
 * Static fixtures are DISABLED users marked with the "zz-inttest-" display
 * name prefix (the sweeper's marker) so they can never sign in and are
 * trivially identifiable in the DEV tenant.
 */
import { randomUUID } from "node:crypto";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";

interface SeedUser {
  id: string;
  displayName: string;
  userPrincipalName: string;
}

/** Resolve the tenant's default verified domain for fixture UPNs. */
async function getDefaultDomain(graphFetch: GraphFetch): Promise<string> {
  const res = await graphFetch("/organization?$select=verifiedDomains");
  const org = (await res.json()).value?.[0];
  const domains: Array<{ name: string; isDefault: boolean }> =
    org?.verifiedDomains ?? [];
  const def = domains.find((d) => d.isDefault) ?? domains[0];
  if (!def) throw new Error("Seed: tenant has no verified domain");
  return def.name;
}

/**
 * Ensure the two static seed users exist (created disabled, random
 * password, never able to sign in). Returns them either way — the suites
 * use them e.g. to guarantee the tenant has >1 user for pagination tests.
 */
export async function ensureSeedUsers(graphFetch: GraphFetch): Promise<SeedUser[]> {
  const domain = await getDefaultDomain(graphFetch);
  const users: SeedUser[] = [];

  for (const n of [1, 2]) {
    const upn = `inttest.user${n}@${domain}`;
    // Idempotency check: look the fixture up by UPN before creating.
    const existing = await graphFetch(
      `/users?$filter=userPrincipalName eq '${upn}'&$select=id,displayName,userPrincipalName`,
    );
    const found = (await existing.json()).value?.[0];
    if (found) {
      users.push(found);
      continue;
    }

    const created = await graphFetch("/users", {
      method: "POST",
      body: JSON.stringify({
        accountEnabled: false, // fixture accounts must never be able to sign in
        displayName: `zz-inttest-user${n}`,
        mailNickname: `inttest.user${n}`,
        userPrincipalName: upn,
        passwordProfile: {
          // Throwaway random password — the account stays disabled anyway.
          password: `Fx!${randomUUID()}`,
          forceChangePasswordNextSignIn: true,
        },
      }),
    });
    users.push(await created.json());
  }

  return users;
}
