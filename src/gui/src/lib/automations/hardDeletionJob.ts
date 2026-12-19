import type { Automation } from "@/types/automation";

/**
 * The Hard Deletion Protection job as the frontend sees it (spec hard-deletion-protection-job):
 * the form rules of its setup and detail pages, and the line T0 Protection shows for it.
 * Pure, so both are unit-tested and the pages only render.
 */

/** The job's template id, as the backend's template catalog names it. */
export const HDP_TEMPLATE_ID = "hard-deletion-protection";

/** Under the groups checkbox: the job never protects role-assignable groups (decision 37, ADR 0031). */
export const HDP_ROLE_ASSIGNABLE_NOTE = "Role-assignable groups are left out: protect them in the Microsoft Entra admin center.";

/**
 * Why the form holds, or null where it does not: saving needs a tier (decision 3), and the groups
 * checkbox needs T0, because no T1 groups are identified from roles or permissions (decision 5).
 */
export function hdpFormHolds(params: Readonly<Record<string, unknown>>): { save: string | null; groups: string | null } {
  const t0 = params.includeT0 === true;
  const t1 = params.includeT1 === true;
  return {
    save: !t0 && !t1 ? "Check at least one tier, T0 or T1." : null,
    groups: !t0 ? "Only T0 groups are protected: no T1 groups are identified from roles or permissions." : null,
  };
}

/** Where T0 Protection's line about the job links to: its setup, or the job and its last run (decision 23). */
export type HdpJobLink = { kind: "deploy"; to: string } | { kind: "job"; to: string; lastRunAt: string | null };

/**
 * The job line of T0 Protection's Hard Deletion Protection fix. Null while the jobs load or when
 * they cannot be read (no IDemFlow Operator, or a failure): the line is left out, the fix stands
 * without it. With several such jobs, the one that ran last.
 */
export function hdpJobLink(read: { isLoading: boolean; error: string | null; automations: readonly Automation[] }): HdpJobLink | null {
  if (read.isLoading || read.error) return null;
  const job = read.automations
    .filter((a) => a.templateId === HDP_TEMPLATE_ID)
    .reduce<Automation | undefined>((last, a) => (!last || (a.lastRunAt ?? "") > (last.lastRunAt ?? "") ? a : last), undefined);
  return job
    ? { kind: "job", to: `/automations/${job.id}`, lastRunAt: job.lastRunAt }
    : { kind: "deploy", to: `/automations/templates/${HDP_TEMPLATE_ID}/deploy` };
}
