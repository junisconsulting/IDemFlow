/**
 * Reads Microsoft's facts for the tier rules (ADR 0017, spec decisions 13–19, 47): Entra role
 * definitions and the action catalog from Microsoft Graph, app roles from the API's service
 * principal, paths per Graph permission from the devx permissions file, Azure built-in role
 * definitions from ARM. Read-only. Any unexpected answer throws, so a run fails whole instead
 * of writing half a data set (decision 44).
 *
 * The caller injects one JSON GET per host, so the reads run with a delegated session, an
 * app-only token or recorded answers alike.
 */

import { MICROSOFT_GRAPH_APP_ID, type ApplicationPermissionFact, type AzureRoleFact, type EntraActionFact, type EntraRoleFact, type PermissionPathFact } from "./types";

/** GET a URL and answer its parsed JSON body; throws on any non-2xx answer. */
export type JsonGet = (url: string) => Promise<unknown>;

export const GRAPH = "https://graph.microsoft.com";
export const ARM = "https://management.azure.com";
/** The devx permissions file (MIT): paths, methods and least-privilege markers per Graph permission. */
export const DEVX_PERMISSIONS_URL =
  "https://raw.githubusercontent.com/microsoftgraph/microsoft-graph-devx-content/master/permissions/new/permissions.json";
/** From this API version on, role definitions carry `condition` (spec decision 47). */
const ARM_ROLE_API_VERSION = "2022-05-01-preview";

/** Throws a format error naming the source, so a run never continues on a changed format. */
function shape(ok: boolean, source: string, what: string): asserts ok {
  if (!ok) throw new Error(`${source}: unexpected format (${what}). The tier data was not written.`);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Read every page of a collection that pages through `nextLinkKey`. */
async function readAll(get: JsonGet, url: string, source: string, nextLinkKey = "@odata.nextLink"): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let next: string | undefined = url;
  while (next) {
    const page = await get(next);
    shape(isObject(page) && Array.isArray(page.value), source, "no value array");
    for (const item of page.value as unknown[]) {
      shape(isObject(item), source, "an item is not an object");
      out.push(item);
    }
    const link = page[nextLinkKey];
    shape(link === undefined || link === null || typeof link === "string", source, "next link");
    next = link ?? undefined;
  }
  return out;
}

/** Role permission conditions that limit a block to the holder's own objects (spec decision 49). */
const OWN_OBJECT_CONDITIONS = new Set(["$SubjectIsOwner", "$ResourceIsSelf"]);

/**
 * The first-party APIs whose application permissions the data tiers (spec decision 10): adding
 * an API is one line. Only Microsoft Graph has paths (the devx file); another API's permissions
 * stay Unclassified until an exception classifies them.
 */
export const TIERED_APIS: readonly string[] = [MICROSOFT_GRAPH_APP_ID];

/** Entra built-in roles with inherited actions resolved (spec decision 18), plus the action catalog. */
export async function readEntraFacts(graphGet: JsonGet): Promise<{ roles: EntraRoleFact[]; catalog: EntraActionFact[] }> {
  const source = "Entra role definitions";
  const raw = await readAll(
    graphGet,
    `${GRAPH}/v1.0/roleManagement/directory/roleDefinitions?$filter=isBuiltIn eq true&$expand=inheritsPermissionsFrom($select=id)`,
    source,
  );
  shape(raw.length > 0, source, "no roles");
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of raw) {
    shape(typeof r.templateId === "string" && typeof r.displayName === "string", source, "templateId or displayName");
    shape(Array.isArray(r.rolePermissions), source, `rolePermissions of ${r.displayName}`);
    for (const p of r.rolePermissions as unknown[]) {
      shape(isObject(p) && isStringArray(p.allowedResourceActions), source, `allowedResourceActions of ${r.displayName}`);
    }
    byId.set((r.id as string).toLowerCase(), r);
    byId.set((r.templateId as string).toLowerCase(), r);
  }

  /** Own permission blocks plus every inherited role's, each role once. */
  const blocks = (role: Record<string, unknown>, seen: Set<string>): EntraRoleFact["permissions"] => {
    seen.add((role.templateId as string).toLowerCase());
    const own = (role.rolePermissions as Record<string, unknown>[]).map((p) => {
      // Only the two conditions Microsoft documents for built-in roles; any other one is a new format.
      const condition = typeof p.condition === "string" && p.condition !== "" ? p.condition : null;
      shape(condition === null || OWN_OBJECT_CONDITIONS.has(condition), source, `unknown condition ${condition} on ${role.displayName}`);
      return { actions: p.allowedResourceActions as string[], ownObjectsOnly: condition !== null };
    });
    const inherited = Array.isArray(role.inheritsPermissionsFrom) ? (role.inheritsPermissionsFrom as Record<string, unknown>[]) : [];
    return [
      ...own,
      ...inherited.flatMap((ref) => {
        const id = String(ref.id).toLowerCase();
        const parent = byId.get(id);
        shape(parent !== undefined, source, `inherited role ${id} of ${role.displayName} not found`);
        return seen.has(id) ? [] : blocks(parent, seen);
      }),
    ];
  };
  const roles = raw.map((r) => ({
    id: (r.templateId as string).toLowerCase(),
    name: r.displayName as string,
    description: typeof r.description === "string" ? r.description : "",
    permissions: blocks(r, new Set()),
  }));

  const catalogSource = "Entra resource actions (beta)";
  const namespaces = await readAll(graphGet, `${GRAPH}/beta/roleManagement/directory/resourceNamespaces?$select=id,name`, catalogSource);
  const catalog: EntraActionFact[] = [];
  for (const ns of namespaces) {
    shape(typeof ns.id === "string", catalogSource, "namespace id");
    const actions = await readAll(
      graphGet,
      `${GRAPH}/beta/roleManagement/directory/resourceNamespaces/${encodeURIComponent(ns.id as string)}/resourceActions`,
      catalogSource,
    );
    for (const a of actions) {
      shape(typeof a.name === "string", catalogSource, "action name");
      catalog.push({
        name: a.name as string,
        verb: typeof a.actionVerb === "string" ? a.actionVerb : null,
        isPrivileged: a.isPrivileged === true,
      });
    }
  }
  shape(catalog.length > 0, catalogSource, "no actions");
  return { roles, catalog };
}

/** Paths per scheme from one devx permission: Application first, delegated as the fallback (decision 16). */
function devxPaths(entry: unknown, permission: string): { paths: PermissionPathFact[]; pathsFrom: ApplicationPermissionFact["pathsFrom"] } {
  const source = "devx permissions file";
  if (entry === undefined) return { paths: [], pathsFrom: null };
  shape(isObject(entry), source, `entry ${permission}`);
  const sets = entry.pathSets ?? [];
  shape(Array.isArray(sets), source, `pathSets of ${permission}`);
  const forScheme = (scheme: string): PermissionPathFact[] =>
    (sets as unknown[]).flatMap((set) => {
      shape(isObject(set) && isStringArray(set.schemeKeys) && isStringArray(set.methods) && isObject(set.paths), source, `a pathSet of ${permission}`);
      if (!(set.schemeKeys as string[]).includes(scheme)) return [];
      return Object.entries(set.paths as Record<string, unknown>).map(([path, marker]) => {
        shape(typeof marker === "string", source, `path marker of ${permission}`);
        const least = /least=([^;]*)/.exec(marker)?.[1]?.split(",").map((s) => s.trim()) ?? [];
        return { methods: set.methods as string[], path, least: least.includes(scheme) };
      });
    });
  const application = forScheme("Application");
  if (application.length > 0) return { paths: application, pathsFrom: "application" };
  const delegated = forScheme("DelegatedWork");
  return delegated.length > 0 ? { paths: delegated, pathsFrom: "delegated" } : { paths: [], pathsFrom: null };
}

/**
 * The application permissions of every API in TIERED_APIS: ids and descriptions from the API's
 * service principal (authoritative for which exist, decision 14), Microsoft Graph's paths from
 * the devx file.
 */
export async function readApplicationPermissionFacts(graphGet: JsonGet, devxGet: JsonGet): Promise<ApplicationPermissionFact[]> {
  const devx = await devxGet(DEVX_PERMISSIONS_URL);
  shape(isObject(devx) && isObject(devx.permissions), "devx permissions file", "no permissions object");
  const permissions = devx.permissions as Record<string, unknown>;

  const out: ApplicationPermissionFact[] = [];
  for (const appId of TIERED_APIS) {
    const source = `App roles of ${appId}`;
    const sp = await graphGet(`${GRAPH}/v1.0/servicePrincipals(appId='${appId}')?$select=appId,appRoles`);
    shape(isObject(sp) && Array.isArray(sp.appRoles), source, "no appRoles");
    let count = 0;
    for (const role of sp.appRoles as unknown[]) {
      shape(isObject(role) && typeof role.id === "string" && typeof role.value === "string", source, "app role id or value");
      shape(isStringArray(role.allowedMemberTypes), source, `allowedMemberTypes of ${role.value}`);
      if (!(role.allowedMemberTypes as string[]).includes("Application")) continue;
      const name = role.value as string;
      out.push({
        resourceAppId: appId,
        id: (role.id as string).toLowerCase(),
        name,
        description: typeof role.description === "string" ? role.description : "",
        ...(appId === MICROSOFT_GRAPH_APP_ID ? devxPaths(permissions[name], name) : { paths: [], pathsFrom: null }),
      });
      count++;
    }
    shape(count > 0, source, "no application permissions");
  }
  // A renamed key in the devx file would otherwise turn every Graph permission Unclassified (decision 44).
  shape(out.some((p) => p.pathsFrom === "application"), "devx permissions file", "no Microsoft Graph permission has application paths");
  return out;
}

/** Azure built-in role definitions at scope `/` (decision 19, verified in decision 47). */
export async function readAzureFacts(armGet: JsonGet): Promise<AzureRoleFact[]> {
  const source = "Azure role definitions";
  const raw = await readAll(
    armGet,
    `${ARM}/providers/Microsoft.Authorization/roleDefinitions?api-version=${ARM_ROLE_API_VERSION}&$filter=type%20eq%20'BuiltInRole'`,
    source,
    "nextLink",
  );
  shape(raw.length > 0, source, "no roles");
  return raw.map((r) => {
    const p = r.properties;
    shape(typeof r.name === "string" && isObject(p) && typeof p.roleName === "string", source, "name or roleName");
    shape(Array.isArray(p.permissions), source, `permissions of ${p.roleName}`);
    return {
      id: (r.name as string).toLowerCase(),
      name: p.roleName as string,
      description: typeof p.description === "string" ? p.description : "",
      permissions: (p.permissions as unknown[]).map((b) => {
        shape(isObject(b), source, `a permission block of ${p.roleName}`);
        const list = (key: string) => {
          const v = b[key] ?? [];
          shape(isStringArray(v), source, `${key} of ${p.roleName}`);
          return v;
        };
        return {
          actions: list("actions"),
          notActions: list("notActions"),
          dataActions: list("dataActions"),
          notDataActions: list("notDataActions"),
          condition: typeof b.condition === "string" && b.condition !== "" ? b.condition : null,
        };
      }),
    };
  });
}
