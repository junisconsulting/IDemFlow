/**
 * Tenant configuration export: the desired state IDemFlow enforces next to
 * the live state verify read, as one JSON file an admin can use without
 * IDemFlow (own scripts through Graph, no lock-in).
 *
 * Built from one Drift Overview run, so the file and the page show the same
 * check. Frontend-only: it uses Apply's body builder, which the backend
 * bundle refuses to include (build-server.mjs).
 */

import { ORG_READ_SCOPES } from "@/config/authConfig";
import { getPimConfigForTier } from "@/config/tieringConfig";
import { buildApplyBody, isResourceWritable } from "@/lib/baselines/baselineApply";
import type { UnifiedCategoryDriftEntry } from "@/lib/baselines/verifyAllCategories";
import { DEFAULT_CA_NAMING_SCHEMA } from "@/lib/eam/caNaming";
import type { GraphFetch } from "@/lib/graph/executeGraphFetch";
import type {
  BaselineResource,
  BaselineResourceVerifyResult,
  DriftedProperty,
} from "@/types/baselines";

/** One resource of the file: desired and live state side by side. */
export interface ConfigExportEntry {
  category: string;
  posture: string;
  displayName?: string;
  graphEndpoint?: string;
  /** `graphEndpoint` lives on Graph beta, so `patch` goes there too. */
  beta?: true;
  odataType?: string;
  /** `graph`: `desired` is a Graph resource body. `idemflow`: IDemFlow's own rule. */
  desiredSchema?: "graph" | "idemflow";
  status: BaselineResourceVerifyResult["status"];
  desired?: unknown;
  /** The live state as verify read it; `null` when the resource does not exist. */
  actual?: unknown;
  /** What differs, as the drift view lists it; only when status is `drifts`. */
  drifts?: DriftedProperty[];
  /** The body Apply would PATCH to `graphEndpoint` to fix every drift. */
  patch?: Record<string, unknown>;
  error?: string;
  /** The tenant lacks this licence, so the check could not run; not counted as unreadable. */
  licenseRequired?: "P1" | "P2";
}

/** The file as a whole. */
export interface TenantConfigExport {
  format: "idemflow-tenant-config";
  formatVersion: 1;
  exportedAt: string;
  idemflowVersion: string;
  tenant: { id: string; displayName: string };
  resources: ConfigExportEntry[];
}

/** The header fields the verify run does not carry. */
export type ConfigExportMeta = Pick<
  TenantConfigExport,
  "exportedAt" | "idemflowVersion" | "tenant"
>;

/**
 * A file, or why there is none: `held` when the desired state was not
 * known during the run, `nothing-read` when every entry failed.
 */
export type ConfigExportOutcome =
  | { kind: "file"; file: TenantConfigExport; unreadable: number }
  | { kind: "held"; reason: string }
  | { kind: "nothing-read"; reason: string };

const CHOICES_UNKNOWN =
  "This instance's baseline choices (active postures and customisations) were not known when the check ran, so the file would show the uncustomised postures as your desired state. Reload the page and export again.";

/**
 * What a resource's check compares against. The three CA checks share one
 * injected config, so each keeps only its own part; a PIM tier compares
 * against the PIM target of that tier, not its (empty) `desired`.
 */
function desiredOf(
  resource: BaselineResource,
): Pick<ConfigExportEntry, "desiredSchema" | "desired"> {
  const check = resource.aggregateCheck;
  if (check?.type === "ca-governance") {
    const config = resource.desired;
    const desired =
      check.check === "break-glass"
        ? { breakGlassUserIds: config.breakGlassUserIds ?? [] }
        : check.check === "snapshot"
          ? { snapshot: config.snapshot ?? null }
          : { namingSchema: config.namingSchema ?? DEFAULT_CA_NAMING_SCHEMA };
    return { desiredSchema: "idemflow", desired };
  }
  if (check?.type === "pim-tier") {
    return { desiredSchema: "idemflow", desired: getPimConfigForTier(check.tier) ?? null };
  }
  // A compared resource's desired is a rule (an allowlist, stricter is compliant), not a body to PATCH.
  if (resource.comparison) return { desiredSchema: "idemflow", desired: resource.desired };
  return { desiredSchema: "graph", desired: resource.desired };
}

/**
 * Apply's body for a drifted singleton it would PATCH, computed from the
 * live state of this run. Undefined for everything else.
 */
function patchOf(r: BaselineResourceVerifyResult): Record<string, unknown> | undefined {
  const { resource, actual } = r;
  if (r.status !== "drifts") return undefined;
  if ((resource.kind ?? "singleton") !== "singleton") return undefined;
  if (!isResourceWritable(resource.writeScopes)) return undefined;
  const body = buildApplyBody(
    resource,
    actual as Record<string, unknown>,
    r.driftedProperties,
  );
  return Object.keys(body).length > 0 ? body : undefined;
}

/** One verified resource as a file entry. */
function entryOf(
  categoryId: string,
  postureId: string,
  r: BaselineResourceVerifyResult,
): ConfigExportEntry {
  const { resource } = r;
  const { desiredSchema, desired } = desiredOf(resource);
  const patch = patchOf(r);
  return {
    category: categoryId,
    posture: postureId,
    displayName: resource.displayName,
    graphEndpoint: resource.graphEndpoint,
    ...(resource.beta ? { beta: true as const } : {}),
    ...(resource.odataType ? { odataType: resource.odataType } : {}),
    desiredSchema,
    status: r.status,
    desired,
    ...(r.status === "error" ? {} : { actual: r.actual ?? null }),
    ...(r.status === "drifts" ? { drifts: r.driftedProperties } : {}),
    ...(patch ? { patch } : {}),
    ...(r.status === "error" ? { error: r.errorMessage ?? "Unknown error" } : {}),
    ...(r.licenseRequired ? { licenseRequired: r.licenseRequired } : {}),
  };
}

/**
 * Turn one all-categories verify run into the export file, in catalog
 * order. Held when the run measured an unknown desired state: the posture
 * choices were not known, or the CA governance store was not (its
 * resources then carry the store's hold sentence instead of its config).
 */
export function buildConfigExport(
  run: { entries: UnifiedCategoryDriftEntry[]; verifiedOnKnownChoices: boolean },
  meta: ConfigExportMeta,
): ConfigExportOutcome {
  if (!run.verifiedOnKnownChoices) return { kind: "held", reason: CHOICES_UNKNOWN };

  const resources: ConfigExportEntry[] = [];
  for (const entry of run.entries) {
    if (!entry.result) {
      resources.push({
        category: entry.categoryId,
        posture: entry.postureId,
        status: "error",
        error: entry.errorMessage ?? "Unknown error",
      });
      continue;
    }
    for (const r of entry.result.resources) {
      const unreadable = r.resource.desired.unreadable;
      if (typeof unreadable === "string") return { kind: "held", reason: unreadable };
      resources.push(entryOf(entry.categoryId, entry.postureId, r));
    }
  }

  const failed = resources.filter((e) => e.status === "error" && !e.licenseRequired);
  if (failed.length === resources.length) {
    return {
      kind: "nothing-read",
      reason: failed[0]?.error ?? "The check returned no resources.",
    };
  }
  return {
    kind: "file",
    file: { format: "idemflow-tenant-config", formatVersion: 1, ...meta, resources },
    unreadable: failed.length,
  };
}

/** `idemflow-config-<domain or tenant id>-<YYYY-MM-DD>.json`, dated in the admin's local time. */
export function configExportFilename(domainOrTenantId: string, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return `idemflow-config-${domainOrTenantId}-${day}.json`;
}

/**
 * The tenant as admins know it, organisation name and default domain, for
 * the file's header and name. Best effort: nulls on any failure, and the
 * export falls back to IDemFlow's label and the tenant id.
 */
export async function readTenantIdentity(
  graphFetch: GraphFetch,
): Promise<{ displayName: string | null; defaultDomain: string | null }> {
  try {
    const response = await graphFetch(
      "/organization?$select=displayName,verifiedDomains",
      { scopes: ORG_READ_SCOPES },
    );
    const data = (await response.json()) as {
      value?: {
        displayName?: string | null;
        verifiedDomains?: { name?: string; isDefault?: boolean }[] | null;
      }[];
    };
    const org = data.value?.[0];
    return {
      displayName: org?.displayName ?? null,
      defaultDomain: org?.verifiedDomains?.find((d) => d.isDefault)?.name ?? null,
    };
  } catch {
    return { displayName: null, defaultDomain: null };
  }
}
