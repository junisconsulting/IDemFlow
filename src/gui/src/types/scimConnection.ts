import type { ActivitySourceDiagnostic } from "./appRegistration";
import type { ConnectorKind, ConnectionHealth } from "@/lib/scim/scimConnection";

/**
 * One provisioning connection = one synchronization JOB, not one app.
 *
 * A service principal can carry more than one job (e.g. an outbound SCIM job
 * beside an on-premises one). Collapsing them per app would silently hide the
 * second, so the table's row granularity is the job and the identity is
 * `spId` + `jobId`.
 */
export interface ScimConnection {
  // ── The application the job belongs to ──────────────────────────────
  spId: string;
  appId: string;
  displayName: string;
  publisherName: string | null;
  appEnabled: boolean;

  // ── The job ─────────────────────────────────────────────────────────
  jobId: string;
  /** Raw Graph template id (e.g. "scim", "AWSSSO", "SalesforceOutDelta") */
  templateId: string;
  connectorKind: ConnectorKind;
  /** Derived verdict — see evaluateHealth() in lib/scim/scimConnection.ts */
  health: ConnectionHealth;

  /** Raw synchronizationJob.status.code, kept for admins who read the Graph docs */
  statusCode: string;
  /** Raw synchronizationJob.schedule.state */
  scheduleState: string;
  /** ISO-8601 duration, e.g. "PT40M" */
  scheduleInterval: string | null;
  quarantineReason: string | null;
  troubleshootingUrl: string | null;

  lastExecutionAt: string | null;
  lastExecutionState: string | null;
  lastSuccessAt: string | null;
  successiveFailures: number;

  /** status.synchronizedEntryCountByType, e.g. [{ type: "User", count: 142 }] */
  synchronizedEntryCounts: { type: string; count: number }[];
  /** Users + groups assigned to the app. null = the count could not be read */
  assignedPrincipals: number | null;
}

/** Result returned by the useScimConnections hook */
export interface ScimConnectionFetchResult {
  connections: ScimConnection[];
  diagnostics: ActivitySourceDiagnostic[];
}
