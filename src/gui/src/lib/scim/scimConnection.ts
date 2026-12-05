/**
 * Pure rules for the SCIM page.
 *
 * Turns a synchronization job's raw Graph status into the one thing an
 * identity admin actually wants to know: is this provisioning connection
 * still live, or has it gone orphaned? Graph exposes the facts (status code,
 * schedule state, last successful run, quarantine reason) but never that
 * verdict — the portal only shows it one app at a time.
 *
 * State-free and Graph-free on purpose, so the classification is testable
 * without a tenant (same split as `src/lib/access/*.ts`: pure rules here,
 * the I/O one level up in the hook).
 */

/** Direction of a synchronization job, derived from its template id. */
export type ConnectorKind = "outbound-scim" | "inbound-hr" | "on-prem" | "unknown";

/** The admin-facing verdict for one provisioning connection. */
export type ConnectionHealth =
  | "healthy"
  | "stale"
  | "paused"
  | "quarantined"
  | "never-run"
  | "orphaned";

/**
 * A job that has never reached a given milestone carries this sentinel
 * instead of null (e.g. steadyStateFirstAchievedTime, and the execution
 * timestamps on some connectors). Rendered unguarded it reads as
 * "2025 years ago", which looks like a catastrophically stale connection.
 */
const ZERO_DATE_PREFIX = "0001-01-01";

/** Normalise a Graph timestamp: the zero-date sentinel and junk become null. */
export function parseGraphDate(value: string | null | undefined): string | null {
  if (!value) return null;
  if (value.startsWith(ZERO_DATE_PREFIX)) return null;
  return isNaN(new Date(value).getTime()) ? null : value;
}

/**
 * Classify a job by its template id.
 *
 * Deliberately a heuristic: Microsoft publishes no machine-readable list of
 * template ids, and the alternative (reading each job's synchronization
 * schema to inspect its source/target directories) means pulling hundreds of
 * KB per job for a list view. The raw template id stays visible in the table,
 * so an admin can always overrule a wrong guess by eye.
 *
 * shortcut: templateId prefix/suffix match. Read the job schema's
 * `directories[]` if the guess ever proves wrong often enough to matter.
 */
export function classifyConnector(templateId: string): ConnectorKind {
  const id = templateId.toLowerCase();

  // Checked first: Entra Cloud Sync / on-premises agent template ids also
  // end in "2aad", which the inbound-HR rule below would otherwise claim.
  if (id.includes("onpremises") || id.includes("ecma") || id.startsWith("ad2aad")) {
    return "on-prem";
  }
  // Inbound HCM connectors write INTO the directory — Workday, SAP
  // SuccessFactors, and the inbound provisioning API.
  if (
    id.startsWith("workday") ||
    id.startsWith("successfactors") ||
    id.startsWith("api2aad") ||
    id.endsWith("2aad") ||
    id.endsWith("2ad")
  ) {
    return "inbound-hr";
  }
  // Outbound SCIM to a third-party service: the generic `scim` template, its
  // 2018-era predecessor `customappsso`, and the gallery connectors, whose
  // ids end in "Out"/"OutDelta" (BoxOutDelta, SalesforceOutDelta, …).
  if (id === "scim" || id === "customappsso" || id.endsWith("out") || id.endsWith("outdelta")) {
    return "outbound-scim";
  }
  return "unknown";
}

/**
 * A connection Microsoft still runs but that has not succeeded in this long
 * is not working, whatever its status code says.
 *
 * shortcut: fixed 7-day window. Cycle intervals are typically PT40M but vary
 * per connector — switch to a multiple of `schedule.interval` if slow
 * connectors start reporting false "stale".
 */
export const STALE_AFTER_DAYS = 7;

export interface HealthInput {
  /** synchronizationJob.status.code */
  statusCode: string;
  /** synchronizationJob.schedule.state */
  scheduleState: string;
  /** Normalised status.lastSuccessfulExecution.timeEnded */
  lastSuccessAt: string | null;
  /** status.countSuccessiveCompleteFailures */
  successiveFailures: number;
  /** servicePrincipal.accountEnabled */
  appEnabled: boolean;
  /** Users + groups assigned to the app; null when the count could not be read */
  assignedPrincipals: number | null;
  connectorKind: ConnectorKind;
  now: Date;
}

/**
 * Classify one connection. First matching rule wins — the order encodes
 * which fact an admin needs to see when several are true at once.
 */
export function evaluateHealth(input: HealthInput): ConnectionHealth {
  // 1. Orphaned — the connection outlived its purpose. Either the app itself
  //    was disabled while the job stayed configured, or nobody is assigned
  //    any more so the job runs against an empty scope.
  //
  //    The assignment rule applies to OUTBOUND connectors only: inbound HR
  //    and on-premises jobs are scoped by attribute filters, not by app
  //    assignments, so zero assignments is their normal state and flagging
  //    them would make the whole column untrustworthy. A null count means the
  //    read failed — unknown is not zero.
  if (!input.appEnabled) return "orphaned";
  if (input.connectorKind === "outbound-scim" && input.assignedPrincipals === 0) {
    return "orphaned";
  }

  // 2. Quarantine — Microsoft disables the job entirely after four weeks
  //    here, so this is the most time-critical state on the page.
  if (input.statusCode === "Quarantine") return "quarantined";

  // 3. Never run — configured but no successful cycle on record yet.
  if (
    input.statusCode === "NotRun" ||
    input.statusCode === "NotConfigured" ||
    !input.lastSuccessAt
  ) {
    return "never-run";
  }

  // 4. Paused — an admin stopped it, or the schedule was switched off.
  if (input.statusCode === "Paused" || input.scheduleState === "Disabled") return "paused";

  // 5. Stale — nominally running, but not actually delivering.
  const ageDays =
    (input.now.getTime() - new Date(input.lastSuccessAt).getTime()) / 86_400_000;
  if (ageDays > STALE_AFTER_DAYS || input.successiveFailures > 0) return "stale";

  return "healthy";
}

/** Admin-facing labels. Shared by the table cells and the CSV export. */
export const HEALTH_LABEL: Record<ConnectionHealth, string> = {
  healthy: "Healthy",
  stale: "Stale",
  paused: "Paused",
  quarantined: "Quarantined",
  "never-run": "Never run",
  orphaned: "Orphaned",
};

export const CONNECTOR_LABEL: Record<ConnectorKind, string> = {
  "outbound-scim": "Outbound SCIM",
  "inbound-hr": "Inbound HR",
  "on-prem": "On-premises",
  unknown: "Unknown",
};

/**
 * Plain-language explanation for a quarantine reason (UX rule 3 — never show
 * the raw Graph enum). An unrecognised reason is passed through rather than
 * swallowed: a code the admin can search for beats "unknown problem".
 */
export function describeQuarantineReason(reason: string | null): string | null {
  if (!reason) return null;
  switch (reason) {
    case "EncounteredQuarantineException":
      return "The provisioning service could not authenticate against the target system — the admin credentials are invalid or expired.";
    case "EncounteredEscrowProportionThreshold":
      return "More than 40% of provisioning events failed. Review the provisioning logs for the underlying errors.";
    case "EncounteredBaseEscrowThreshold":
    case "EncounteredTotalEscrowThreshold":
      return "Too many individual objects failed to provision. Review the provisioning logs for the underlying errors.";
    case "QuarantineOnDemand":
      return "Microsoft placed this connection in quarantine manually after detecting a problem with the application.";
    default:
      return reason;
  }
}
