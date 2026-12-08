import { useRef, useState } from "react";
import { Download, Upload, Loader2, AlertTriangle, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { downloadFile } from "@/lib/download";
import { adminFetch, refusalMessage } from "@/lib/adminApi";
import {
  buildBackup,
  buildBackupFilename,
  hasEntries,
  parseBackup,
  type SettingsBackup,
} from "@/lib/settings-backup";
import { base64ToBytes, bytesToBase64 } from "@/lib/base64";
import type { Automation } from "@/types/automation";
import type { NotificationTemplate } from "@/types/notificationTemplate";
import type { ConnectedTenant } from "@/types/tenant";

/**
 * Export / import of the complete instance configuration, as two buttons in
 * the Settings page header.
 *
 * Everything runs through the existing APIs rather than a dedicated
 * backup endpoint. `PUT /api/config` already validates colours, GUIDs,
 * URLs, TAP bounds and naming conventions, and `GET /api/config` already
 * masks the client secret — reusing them means the import cannot bypass a
 * check the UI is subject to, and there is no second copy of the rules to
 * drift.
 *
 * The trade-off: an import is a sequence of requests, not one transaction.
 * A section can therefore succeed while a later one fails, so every step
 * reports its own outcome and the admin sees exactly what landed instead
 * of a single "failed" that hides four successes.
 */

/** Outcome of one imported section, shown in the result list. */
interface SectionResult {
  section: string;
  applied: number;
  skipped: number;
  failed: { item: string; error: string }[];
}

type Phase = "confirm" | "applying" | "done";

/** Read a JSON endpoint, throwing a readable error on a non-OK status. */
async function getJson<T>(url: string): Promise<T> {
  const res = await adminFetch(url);
  if (!res.ok) throw new Error(`${url}: ${await refusalMessage(res)}`);
  return (await res.json()) as T;
}

/**
 * Send one write request and translate the outcome into a section result
 * line. `skipOn` marks statuses that are an expected no-op rather than a
 * failure — an already-connected tenant (409) or a template key this build
 * no longer ships (404).
 */
async function putJson(
  url: string,
  method: "PUT" | "POST",
  body: unknown,
  skipOn: number[] = [],
): Promise<"applied" | "skipped" | string> {
  try {
    const res = await adminFetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return "applied";
    if (skipOn.includes(res.status)) return "skipped";
    const detail = await res.json().catch(() => null);
    const message =
      detail && typeof detail === "object" && typeof (detail as { error?: unknown }).error === "string"
        ? (detail as { error: string }).error
        : `Server responded with ${res.status}`;
    return message;
  } catch (err) {
    return err instanceof Error ? err.message : "Request failed";
  }
}

/** Apply one list of items and tally the outcomes into a section result. */
async function importList<T>(
  section: string,
  items: T[],
  label: (item: T) => string,
  request: (item: T) => Promise<"applied" | "skipped" | string>,
): Promise<SectionResult> {
  const result: SectionResult = { section, applied: 0, skipped: 0, failed: [] };
  for (const item of items) {
    const outcome = await request(item);
    if (outcome === "applied") result.applied++;
    else if (outcome === "skipped") result.skipped++;
    else result.failed.push({ item: label(item), error: outcome });
  }
  return result;
}

/** Same tally for a section that is a single request. */
function importOne(section: string, outcome: "applied" | "skipped" | string): SectionResult {
  const ok = outcome === "applied";
  return {
    section,
    applied: ok ? 1 : 0,
    skipped: 0,
    failed: ok ? [] : [{ item: section, error: outcome }],
  };
}

/**
 * Read the stored customer logo as Base64; null when none is stored (404).
 * Any other failure throws and fails the export: writing "no logo" by
 * mistake would remove the target instance's logo on import.
 */
async function readCustomerLogo(): Promise<string | null> {
  const res = await adminFetch("/api/branding/logo");
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`/api/branding/logo: ${await refusalMessage(res)}`);
  return bytesToBase64(await res.arrayBuffer());
}

/**
 * Make the instance's logo match the backup: upload the file's logo through
 * the same route as Settings, or remove the current one when the file has
 * none (decision 18). Both requests are idempotent.
 */
async function importCustomerLogo(logo: string | undefined): Promise<"applied" | string> {
  try {
    const res = await adminFetch(
      "/api/branding/logo",
      logo
        ? { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: base64ToBytes(logo) }
        : { method: "DELETE" },
    );
    return res.ok ? "applied" : await refusalMessage(res);
  } catch (err) {
    return err instanceof Error ? err.message : "Request failed";
  }
}

export function SettingsBackupButtons() {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);
  const [phase, setPhase] = useState<Phase>("confirm");
  const [pending, setPending] = useState<SettingsBackup | null>(null);
  const [results, setResults] = useState<SectionResult[]>([]);

  // ── Export ────────────────────────────────────────────────────────────
  async function handleExport() {
    setExporting(true);
    try {
      // Reads only — safe to run together.
      const [
        config,
        templates,
        automations,
        postureOverrides,
        caGovernance,
        tenants,
        customerLogo,
      ] = await Promise.all([
        getJson<Record<string, unknown>>("/api/config"),
        getJson<Record<string, NotificationTemplate>>("/api/notification-templates"),
        getJson<{ automations: Automation[] }>("/api/automations"),
        getJson<{ overrides: Record<string, unknown> }>("/api/posture-overrides"),
        getJson<{ version?: number; tenants?: Record<string, unknown> }>(
          "/api/ca-governance",
        ),
        getJson<{ tenants: ConnectedTenant[] }>("/api/tenants"),
        readCustomerLogo(),
      ]);

      const backup = buildBackup({
        config,
        templates,
        automations: automations.automations ?? [],
        postureOverrides,
        caGovernance,
        tenants: tenants.tenants ?? [],
        customerLogo,
        appVersion: __APP_VERSION__,
      });

      downloadFile(JSON.stringify(backup, null, 2), buildBackupFilename(), "application/json");
      toast.success("Settings exported", {
        description: "The client secret is not included — re-enter it on the new instance.",
      });
    } catch (err) {
      toast.error("Export failed", {
        description: err instanceof Error ? err.message : "Could not read the current settings.",
      });
    } finally {
      setExporting(false);
    }
  }

  // ── Import: pick a file ───────────────────────────────────────────────
  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Reset so picking the same file again re-triggers this handler.
    event.target.value = "";
    if (!file) return;

    const parsed = parseBackup(await file.text());
    if ("error" in parsed) {
      toast.error("This file cannot be imported", { description: parsed.error });
      return;
    }
    setPending(parsed.backup);
    setResults([]);
    setPhase("confirm");
  }

  // ── Import: apply ─────────────────────────────────────────────────────
  /**
   * Sequential by necessity, not by style: the backend derives an
   * automation's id from `Date.now()`, so parallel creates collide inside
   * the same millisecond and overwrite each other.
   *
   * Settings go first because the mail templates are rendered against the
   * branding they carry.
   */
  async function handleApply() {
    if (!pending) return;
    setPhase("applying");
    try {
      await applySections(pending);
    } catch (err) {
      // Nothing may leave the dialog stuck on the spinner: while the phase
      // is "applying" the modal refuses to close, so an unexpected throw
      // would strand the admin on a page they cannot dismiss.
      setResults([
        {
          section: "Import",
          applied: 0,
          skipped: 0,
          failed: [{ item: "Import", error: err instanceof Error ? err.message : "Unexpected error" }],
        },
      ]);
      setPhase("done");
    }
  }

  async function applySections(pending: SettingsBackup) {
    const collected: SectionResult[] = [];

    // 1 — Settings. One merge request; omitting backendClientSecret makes
    // the server keep whatever this instance already has.
    if (Object.keys(pending.config).length > 0) {
      collected.push(importOne("Settings", await putJson("/api/config", "PUT", pending.config)));
    }

    // 1b — Customer logo, with the rest of the branding. Always runs: a file
    // without a logo removes this instance's logo. The branding read is
    // refreshed so the sidebar shows the result before the page reloads.
    collected.push(importOne("Customer logo", await importCustomerLogo(pending.customerLogo)));
    void queryClient.invalidateQueries({ queryKey: ["branding"] });

    // 2 — Mail templates. A key this build no longer ships is skipped, not failed.
    if (pending.notificationTemplates.length > 0) {
      collected.push(
        await importList("Mail templates", pending.notificationTemplates, (t) => t.key, (t) =>
          putJson(
            `/api/notification-templates/${encodeURIComponent(t.key)}`,
            "PUT",
            { subject: t.subject, content: t.content, documentUrl: t.documentUrl, faqUrl: t.faqUrl },
            [404],
          ),
        ),
      );
    }

    // 3 — Baselines. Two independent slices: the customized resources and
    // the posture SELECTION per category. An instance can carry either
    // without the other, so gating on the overrides alone would silently
    // drop a tenant's posture picks.
    if (hasEntries(pending.postureOverrides.overrides) || hasEntries(pending.postureOverrides.activePostures)) {
      collected.push(
        importOne(
          "Baselines",
          await putJson("/api/posture-overrides", "PUT", pending.postureOverrides),
        ),
      );
    }

    // 4 — Conditional Access governance. Written per tenant, because the
    // endpoint is keyed that way: snapshots and break-glass account ids
    // are full of GUIDs that only exist in one directory, so there is no
    // meaningful "apply to all" here.
    const caTenants = pending.caGovernance?.tenants;
    if (hasEntries(caTenants)) {
      collected.push(
        await importList(
          "Conditional Access",
          Object.entries(caTenants ?? {}),
          ([tenantId]) => tenantId,
          async ([tenantId, value]) =>
            putJson(
              `/api/ca-governance/${encodeURIComponent(tenantId)}`,
              "PUT",
              value,
            ),
        ),
      );
    }

    // 5 — Tenants. Already connected (409) is the expected case on re-import.
    // POST always creates the record enabled, so a tenant the admin had
    // deliberately parked needs a follow-up PUT — otherwise the import
    // quietly puts IDemFlow back to work against it.
    if (pending.tenants.length > 0) {
      collected.push(
        await importList("Tenants", pending.tenants, (t) => t.displayName || t.id, async (t) => {
          const outcome = await putJson("/api/tenants", "POST", t, [409]);
          if (outcome === "applied" && t.enabled === false) {
            const disabled = await putJson(`/api/tenants/${encodeURIComponent(t.id)}`, "PUT", { enabled: false });
            if (disabled !== "applied") return disabled;
          }
          return outcome;
        }),
      );
    }

    // 6 — Account domains, after the tenants so a tenant connected by step 5
    // can take its values. Only the two keys are sent, never other tenant
    // fields; a tenant this instance does not have (404) is skipped.
    const domainTenants = pending.accountDomains;
    if (hasEntries(domainTenants)) {
      collected.push(
        await importList(
          "Account domains",
          Object.entries(domainTenants ?? {}),
          ([tenantId]) => tenantId,
          ([tenantId, { adminAccountDomain, cloudUserDomain }]) =>
            putJson(
              `/api/tenants/${encodeURIComponent(tenantId)}`,
              "PUT",
              { adminAccountDomain, cloudUserDomain },
              [404],
            ),
        ),
      );
    }

    // 7 — Automations. Imported disabled (set in buildBackup) so a fresh
    // instance never starts firing tenant-changing jobs the moment its
    // configuration lands.
    //
    // POST always creates, so an automation whose name is already present
    // is skipped rather than duplicated: this import is explicitly allowed
    // to fail half-way, and re-running the same file must not leave two
    // copies of every job behind.
    //
    // So a failed or refused read of the existing names fails the section
    // instead of reading as "none yet": an empty set would POST a duplicate
    // of every automation this instance already has.
    if (pending.automations.length > 0) {
      const existing = await getJson<{ automations: Automation[] }>("/api/automations")
        .then((data) => new Set(data.automations.map((a) => a.name)))
        .catch((err: unknown) => (err instanceof Error ? err.message : "Could not read the existing automations"));
      collected.push(
        typeof existing === "string"
          ? importOne("Automations", existing)
          : await importList("Automations", pending.automations, (a) => a.name || a.templateId, async (a) =>
              existing.has(a.name) ? "skipped" : putJson("/api/automations", "POST", a),
            ),
      );
    }

    setResults(collected);
    setPhase("done");
  }

  const failedCount = results.reduce((sum, r) => sum + r.failed.length, 0);

  return (
    <div className="flex items-center gap-2">
      <Button variant="outline" size="sm" onClick={handleExport} disabled={exporting}>
        {exporting ? (
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        ) : (
          <Download className="mr-2 h-4 w-4" />
        )}
        Export settings
      </Button>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleFile}
      />
      <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
        <Upload className="mr-2 h-4 w-4" />
        Import settings
      </Button>

      <Dialog open={pending !== null} onOpenChange={(open) => !open && phase !== "applying" && setPending(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {phase === "done" ? "Import finished" : "Import settings"}
            </DialogTitle>
            <DialogDescription>
              {phase === "done"
                ? "Reload the page so every view picks up the imported configuration."
                : "Review what this file contains before it is applied."}
            </DialogDescription>
          </DialogHeader>

          {/* ── Confirm ──────────────────────────────────────────────── */}
          {phase === "confirm" && pending && (
            <div className="space-y-4">
              <dl className="space-y-1 text-sm">
                <SummaryRow label="Settings fields" value={Object.keys(pending.config).length} />
                <SummaryRow label="Mail templates" value={pending.notificationTemplates.length} />
                <SummaryRow label="Automations" value={pending.automations.length} />
                <SummaryRow
                  label="Baseline categories"
                  value={
                    new Set([
                      ...Object.keys(pending.postureOverrides.overrides ?? {}),
                      ...Object.keys(pending.postureOverrides.activePostures ?? {}),
                    ]).size
                  }
                />
                <SummaryRow label="Connected tenants" value={pending.tenants.length} />
                <SummaryRow
                  label="Customer logo"
                  value={pending.customerLogo ? "included" : "none, the current logo will be removed"}
                />
              </dl>
              <Alert>
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>
                  Settings in this file overwrite the current ones. Automations are
                  imported disabled — enable them once you have reviewed their
                  schedules. The client secret is never part of an export and must be
                  re-entered under Notifications → Sending.
                </AlertDescription>
              </Alert>
            </div>
          )}

          {/* ── Applying ─────────────────────────────────────────────── */}
          {phase === "applying" && (
            <div className="space-y-3 py-8 text-center">
              <Loader2 className="mx-auto h-6 w-6 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Applying settings…</p>
            </div>
          )}

          {/* ── Done ─────────────────────────────────────────────────── */}
          {phase === "done" && (
            <div className="space-y-3">
              {results.map((result) => (
                <div key={result.section} className="text-sm">
                  <div className="flex items-center gap-2">
                    {result.failed.length === 0 ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-amber-600" />
                    )}
                    <span className="font-medium">{result.section}</span>
                    <span className="text-muted-foreground">
                      {result.applied} applied
                      {result.skipped > 0 && `, ${result.skipped} skipped`}
                      {result.failed.length > 0 && `, ${result.failed.length} failed`}
                    </span>
                  </div>
                  {result.failed.map((failure) => (
                    <p key={failure.item} className="ml-6 text-xs text-muted-foreground">
                      {failure.item}: {failure.error}
                    </p>
                  ))}
                </div>
              ))}
              {failedCount === 0 && (
                <Alert>
                  <CheckCircle2 className="h-4 w-4" />
                  <AlertDescription>
                    Everything was applied. Re-enter the client secret under
                    Notifications → Sending if this instance sends mail.
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}

          <DialogFooter>
            {phase === "confirm" && (
              <>
                <Button variant="outline" onClick={() => setPending(null)}>
                  Cancel
                </Button>
                <Button onClick={handleApply}>Import</Button>
              </>
            )}
            {phase === "done" && (
              <Button onClick={() => window.location.reload()}>Reload page</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** One label/value line in the pre-import summary. */
function SummaryRow({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="flex justify-between">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
