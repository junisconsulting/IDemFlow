import { ArrowRight, Loader2, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/shared/DisabledReason";
import type { DriftedProperty } from "@/types/baselines";
import { describePropertyValue, fixConsequence } from "@/lib/baselines/knownPropertyValues";

interface DriftDiffViewerProps {
  driftedProperties: DriftedProperty[];
  /**
   * Optional per-property apply callback. When provided, each row gets
   * a small "Fix" button that PATCHes only that single leaf — used on
   * the Drift Overview to support granular remediation. Omit to render
   * a plain read-only diff (e.g. inside the Verify dialog where the
   * apply CTA lives at the bottom).
   */
  onApplyProperty?: (drift: DriftedProperty) => void;
  /**
   * Property name currently being patched. The matching row's button
   * shows a spinner and is disabled. Used together with
   * `onApplyProperty` to give immediate feedback on the row the admin
   * just clicked.
   */
  applyingPropertyName?: string | null;
  /** Globally disable all per-property fix buttons (e.g. while bulk apply runs) */
  disableApply?: boolean;
  /** Why fixing is held (shown on hover), which also disables the fix buttons */
  applyHoldReason?: string | null;
}

/**
 * Render any JSON value as a stable, scannable string. Objects and arrays
 * are stringified with 2-space indentation; primitives are rendered as
 * their natural string form (numbers, booleans, null all round-trip
 * cleanly).
 *
 * Empty strings render as the explicit token `""` so the user knows the
 * value is empty (rather than missing) — important when distinguishing
 * cleared vs. unchanged properties.
 */
function formatValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "—";
  if (typeof value === "string") return value === "" ? '""' : value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * One side of the diff — the current (red) or desired (green) value.
 *
 * When the value is a well-known opaque identifier (e.g. a
 * `guestUserRoleId` role-template GUID), the human-readable label is
 * shown as the primary text and the raw GUID is kept as muted
 * secondary text. A bare GUID tells an identity admin nothing about
 * the configuration behind it; the label ("Restricted access") does.
 * Unknown values fall back to the plain mono rendering.
 */
function DiffValueCell({
  propertyName,
  rawValue,
  formatted,
  tone,
}: {
  propertyName: string;
  rawValue: unknown;
  /** Pre-computed formatValue() output for the raw value. */
  formatted: string;
  tone: "current" | "desired";
}) {
  const palette =
    tone === "current"
      ? "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200"
      : "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200";
  const description = describePropertyValue(propertyName, rawValue);

  if (description) {
    return (
      <span
        className={`block break-all rounded border px-2 py-1 text-xs ${palette}`}
        title={description.detail}
      >
        <span className="font-semibold">{description.label}</span>
        <span className="mt-0.5 block font-mono text-[10px] opacity-70">
          {formatted}
        </span>
      </span>
    );
  }

  return (
    <span
      className={`block break-all rounded border px-2 py-1 font-mono text-xs ${palette}`}
      title={tone === "current" ? "Current value" : "Desired value (baseline)"}
    >
      {formatted}
    </span>
  );
}

/**
 * Property-level side-by-side diff view. For each drifted property we
 * render `currentValue → desiredValue` so the admin sees both states
 * without juggling tabs.
 *
 * Color coding follows the convention used in change-review tools:
 *   - red background on the current (drifted) value
 *   - green background on the desired (baseline) value
 *
 * Multi-line values render in a `<pre>` block to preserve indentation
 * for objects / arrays. Single-line values stay inline so the table
 * stays compact in the common case.
 */
export function DriftDiffViewer({
  driftedProperties,
  onApplyProperty,
  applyingPropertyName,
  disableApply,
  applyHoldReason = null,
}: DriftDiffViewerProps) {
  if (driftedProperties.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No property-level details available for this drift.
      </p>
    );
  }

  return (
    <ul className="space-y-3">
      {driftedProperties.map((prop, i) => {
        const current = formatValue(prop.currentValue);
        const desired = formatValue(prop.desiredValue);
        const isMultiline = current.includes("\n") || desired.includes("\n");
        const isApplyingThis = applyingPropertyName === prop.propertyName;
        const consequence = fixConsequence(prop.propertyName, prop.desiredValue);

        return (
          <li key={`${prop.propertyName}-${i}`} className="rounded-md border p-3">
            <div className="mb-2 flex items-start justify-between gap-2">
              <div className="font-mono text-xs font-semibold">
                {prop.propertyName}
              </div>
              {onApplyProperty && (
                <DisabledReason reason={applyHoldReason}>
                  <Button
                    variant="destructive"
                    size="sm"
                    className="h-6 shrink-0 px-2 text-[11px]"
                    disabled={disableApply || isApplyingThis || applyHoldReason !== null}
                    onClick={() => onApplyProperty(prop)}
                    title="Patch only this property via Microsoft Graph"
                  >
                    {isApplyingThis ? (
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                    ) : (
                      <Wrench className="mr-1 h-3 w-3" />
                    )}
                    Fix
                  </Button>
                </DisabledReason>
              )}
            </div>

            {isMultiline ? (
              // Stacked layout for multi-line values so each block keeps
              // its indentation and the overall card stays readable.
              <div className="space-y-2">
                <div>
                  <div className="mb-1 text-xs font-medium text-red-700 dark:text-red-400">
                    Current
                  </div>
                  <pre className="overflow-x-auto rounded border border-red-200 bg-red-50 p-2 text-xs text-red-900 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
                    {current}
                  </pre>
                </div>
                <div className="flex justify-center text-muted-foreground">
                  <ArrowRight className="h-4 w-4" />
                </div>
                <div>
                  <div className="mb-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    Desired (baseline)
                  </div>
                  <pre className="overflow-x-auto rounded border border-emerald-200 bg-emerald-50 p-2 text-xs text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                    {desired}
                  </pre>
                </div>
              </div>
            ) : (
              // Inline current → desired layout for single-line values.
              <div className="grid items-center gap-2 sm:grid-cols-[1fr_auto_1fr]">
                <DiffValueCell
                  propertyName={prop.propertyName}
                  rawValue={prop.currentValue}
                  formatted={current}
                  tone="current"
                />
                <ArrowRight className="hidden h-4 w-4 text-muted-foreground sm:block" />
                <DiffValueCell
                  propertyName={prop.propertyName}
                  rawValue={prop.desiredValue}
                  formatted={desired}
                  tone="desired"
                />
              </div>
            )}
            {prop.note && <p className="mt-2 text-xs text-muted-foreground">{prop.note}</p>}
            {consequence && <p className="mt-2 text-xs font-medium text-amber-700 dark:text-amber-400">{consequence}</p>}
          </li>
        );
      })}
    </ul>
  );
}
