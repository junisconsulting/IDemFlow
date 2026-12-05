/**
 * The tenants Microsoft's own apps are registered in — a service principal
 * whose `appOwnerOrganizationId` is one of them is a Microsoft app.
 *
 * `f8cdef31-…` is the Microsoft Services tenant Microsoft documents for its
 * first-party apps. `72f988bf-…` is Microsoft's corporate tenant, which owns
 * apps such as Microsoft Graph Command Line Tools, Azure VPN and Data
 * Migration Service (verified live in the DEV tenant 2026-11-09, logged by
 * list-loading.int.test.ts).
 *
 * A module of its own so pure rules can import it without pulling in a React
 * hook: Permission Check runs in the backend bundle for Permission Watch.
 */
export const MICROSOFT_TENANT_IDS: readonly string[] = [
  "f8cdef31-a31e-4b4a-93e4-5f571e91255a",
  "72f988bf-86f1-41af-91ab-2d7cd011db47",
];

/** Is this service principal's owning tenant one of Microsoft's? */
export function isMicrosoftOwned(appOwnerOrganizationId: string | null | undefined): boolean {
  return !!appOwnerOrganizationId && MICROSOFT_TENANT_IDS.includes(appOwnerOrganizationId);
}
