import { describe, expect, it } from "vitest";
import { HDP_TEMPLATE_ID, hdpFormHolds, hdpJobLink } from "./hardDeletionJob";
import type { Automation } from "@/types/automation";

const job = (id: string, lastRunAt: string | null, templateId = HDP_TEMPLATE_ID) => ({ id, templateId, lastRunAt }) as Automation;

describe("hardDeletionJob (spec hard-deletion-protection-job)", () => {
  it("holds the save without a tier and the groups checkbox without T0 (decisions 3, 5)", () => {
    expect(hdpFormHolds({ includeT0: true, includeT1: true })).toEqual({ save: null, groups: null });
    const onlyT1 = hdpFormHolds({ includeT0: false, includeT1: true });
    expect(onlyT1.save).toBeNull();
    expect(onlyT1.groups).toMatch(/no T1 groups/);
    expect(hdpFormHolds({ includeT0: false, includeT1: false }).save).toMatch(/at least one tier/);
  });

  it("links to the setup when no job exists, else to the job that ran last (decision 23)", () => {
    const read = { isLoading: false, error: null };
    expect(hdpJobLink({ ...read, automations: [job("1", null, "permission-watch")] })).toEqual({
      kind: "deploy",
      to: `/automations/templates/${HDP_TEMPLATE_ID}/deploy`,
    });
    expect(
      hdpJobLink({ ...read, automations: [job("1", null), job("2", "2026-12-19T03:00:00Z"), job("3", "2026-12-18T03:00:00Z")] }),
    ).toEqual({ kind: "job", to: "/automations/2", lastRunAt: "2026-12-19T03:00:00Z" });
  });

  it("leaves the line out while loading and when the jobs cannot be read", () => {
    expect(hdpJobLink({ isLoading: true, error: null, automations: [] })).toBeNull();
    expect(hdpJobLink({ isLoading: false, error: "needs IDemFlow Operator", automations: [] })).toBeNull();
  });
});
