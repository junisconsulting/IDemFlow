/**
 * Orphan sweeper for integration-test fixtures.
 *
 * Deletes leftovers from crashed/aborted test runs, identified by marker:
 *   - users        whose displayName starts with "zz-inttest-"
 *   - applications whose displayName starts with "zz-inttest-"
 *   - groups       whose displayName starts with "grp-int-st-inttest"
 *     (ephemeral groups created by the naming suite — convention-compliant,
 *      scope segment carries the inttest marker)
 *
 * Tenant-guarded: refuses to run against anything but the configured DEV
 * tenant. Usage: npm run test:integration:cleanup
 */
import { getToken, assertDevTenant } from "./auth.mjs";

const GRAPH = "https://graph.microsoft.com/v1.0";
const token = await getToken();
await assertDevTenant(token);

/** GET all pages of a Graph collection (bare fetch — no app code needed here). */
async function getAll(url) {
  const items = [];
  let next = url;
  while (next) {
    const res = await fetch(next, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`GET ${next} failed: HTTP ${res.status}`);
    const data = await res.json();
    items.push(...data.value);
    next = data["@odata.nextLink"] ?? null;
  }
  return items;
}

/** DELETE one directory object, logging the outcome. */
async function remove(kind, id, label) {
  const res = await fetch(`${GRAPH}/${kind}/${id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  console.log(`${res.ok ? "deleted" : `FAILED (HTTP ${res.status})`}: ${kind}/${label}`);
}

// Graph displayName filters only support startsWith — that is exactly what
// the marker prefixes are designed for.
const users = await getAll(
  `${GRAPH}/users?$filter=startswith(displayName,'zz-inttest-')&$select=id,displayName`,
);
const apps = await getAll(
  `${GRAPH}/applications?$filter=startswith(displayName,'zz-inttest-')&$select=id,displayName`,
);
const groups = await getAll(
  `${GRAPH}/groups?$filter=startswith(displayName,'grp-int-st-inttest')&$select=id,displayName`,
);
// The api-permissions suite creates a service principal separately from its
// application (POST /servicePrincipals {appId}). An aborted run can leave the
// SP behind — and an orphaned SP still HOLDS whatever permissions the run
// granted it, so this sweep matters more than the others.
const servicePrincipals = await getAll(
  `${GRAPH}/servicePrincipals?$filter=startswith(displayName,'zz-inttest-')&$select=id,displayName`,
);

if (users.length + apps.length + groups.length + servicePrincipals.length === 0) {
  console.log("No integration-test leftovers found — tenant is clean.");
} else {
  for (const u of users) await remove("users", u.id, u.displayName);
  // Service principals before applications: deleting the application can take
  // its SP with it, and a second DELETE would then report a spurious failure.
  for (const s of servicePrincipals) await remove("servicePrincipals", s.id, s.displayName);
  for (const a of apps) await remove("applications", a.id, a.displayName);
  for (const g of groups) await remove("groups", g.id, g.displayName);
}
