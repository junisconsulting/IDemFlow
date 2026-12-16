import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Loader2,
  RotateCcw,
  Save,
  ShieldAlert,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DisabledReason } from "@/components/shared/DisabledReason";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { usePostureOverrides } from "@/hooks/usePostureOverrides";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";
import {
  countOverrideLeaves,
  diffAgainstRecommendation,
} from "@/lib/baselines/postureOverrides";
import { isAggregateKind, resourceKey } from "@/lib/baselines/resourceKey";
import { getErrorMessage } from "@/lib/errors";
import type {
  BaselineCategory,
  BaselinePosture,
  BaselineResource,
} from "@/types/baselines";

interface CustomizePostureSheetProps {
  category: BaselineCategory;
  posture: BaselinePosture;
  /** Controls whether the sheet is open */
  open: boolean;
  /** Close callback (cancel or after-save) */
  onClose: () => void;
}

/** Per-resource editor state — what the textarea currently contains and any parse error */
interface ResourceEditorState {
  /** Pretty-printed JSON shown in the textarea */
  text: string;
  /** Last successful parse — kept so we can show "no changes" clearly */
  parsed: Record<string, unknown> | null;
  /** Live JSON parse / structural error, or null if valid */
  parseError: string | null;
}

/** Build a fresh editor state from the merged effective desired (recommendation + override) */
function makeEditorState(merged: Record<string, unknown>): ResourceEditorState {
  return {
    text: JSON.stringify(merged, null, 2),
    parsed: merged,
    parseError: null,
  };
}

/**
 * CustomizePostureSheet — Phase A JSON-based override editor.
 *
 * Architecture (see lib/baselines/postureOverrides.ts):
 *   - Recommendations stay in code (postureCatalog.ts). Never mutated.
 *   - Admin's edits are diffed against the recommendation; only the
 *     diverging leaves are persisted as a sparse override.
 *   - Verify/apply paths deep-merge the override on top of the
 *     recommendation, so admins keep getting future recommendation
 *     updates for every leaf they did NOT explicitly customise.
 *
 * Per-resource UX:
 *   - Recommendation panel (read-only) shows what we ship.
 *   - JSON textarea is pre-filled with the *effective* desired
 *     (recommendation + current override). Admin edits in place.
 *   - "Reset to recommendation" wipes the override for that resource.
 *   - Live JSON parse validation surfaces typos before save.
 *
 * Save flow:
 *   1. Validate every textarea parses as JSON.
 *   2. For T0 categories, show an extra confirmation dialog with the
 *      per-resource diff list — destructive-action UX guard from
 *      CLAUDE.md.
 *   3. Compute sparse diff per resource and PUT the full override map
 *      to the backend in one call.
 *   4. usePostureOverrides broadcasts the change so other hooks
 *      (Drift Overview, catalog cards) update without a re-fetch.
 */
export function CustomizePostureSheet({
  category,
  posture,
  open,
  onClose,
}: CustomizePostureSheetProps) {
  const {
    getOverridesForPosture,
    setPostureOverrides,
    isSaving,
    known: overridesKnown,
    isLoading: overridesLoading,
  } = usePostureOverrides();
  const isAdmin = useIsIdemflowAdmin();
  // Customisations are instance-wide and the backend takes them from Admins
  // only, so everyone else gets a read-only editor. The save replaces every
  // posture's customisations at once, so it also waits until they are read
  // (setPostureOverrides refuses as well).
  const editHold = isAdmin ? null : "Only IDemFlow Admins can change this.";
  const saveHold =
    editHold ??
    (overridesKnown
      ? null
      : overridesLoading
        ? "Reading this instance's customisations…"
        : "This instance's customisations could not be read, and saving now would delete every other one. Reload the page.");

  // Editor state per resource. Keyed by graphEndpoint so we can map
  // back when computing the sparse override.
  const [editors, setEditors] = useState<Record<string, ResourceEditorState>>(
    {},
  );
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [pendingT0Confirm, setPendingT0Confirm] = useState(false);
  /**
   * Snapshot of the persisted overrides at the moment the sheet was
   * opened. Used to distinguish "currently active overrides" (which
   * are normal, no save needed) from "unsaved edits" (which the admin
   * still needs to commit).
   *
   * Without this, the diff-against-recommendation count would always
   * surface as "pending" even after a successful save — because the
   * editor pre-fills with the merged effective desired, which still
   * diffs against the *recommendation*.
   */
  const [savedSnapshot, setSavedSnapshot] = useState<
    Record<string, Record<string, unknown>>
  >({});

  // Initialise / reset editor state every time the sheet opens. We
  // intentionally don't keep edits across closes — the admin should
  // see the persisted state every time they re-open.
  //
  // Aggregate resources are excluded from the editor map: they share a
  // graphEndpoint with their siblings (the override store would
  // collide) and have no `desired` body to edit. They render as a
  // read-only block instead.
  useEffect(() => {
    if (!open) return;
    const overrides = getOverridesForPosture(category.id, posture.id);
    const next: Record<string, ResourceEditorState> = {};
    const expand: Record<string, boolean> = {};
    const snapshot: Record<string, Record<string, unknown>> = {};
    for (const resource of posture.resources) {
      if (isAggregateKind(resource)) continue;
      const override = overrides[resource.graphEndpoint] ?? {};
      const merged = deepMerge(resource.desired, override);
      next[resource.graphEndpoint] = makeEditorState(merged);
      snapshot[resource.graphEndpoint] = override;
      // Auto-expand resources that already carry overrides so the
      // admin sees their previous edits without scrolling.
      expand[resource.graphEndpoint] =
        Object.keys(override).length > 0 || posture.resources.length === 1;
    }
    setEditors(next);
    setExpanded(expand);
    setSavedSnapshot(snapshot);
  }, [open, category.id, posture, getOverridesForPosture]);

  /**
   * Compute the per-resource sparse diff against the recommendation.
   * Drives both the "X overrides active" badge and the actual save
   * payload — keeping the source of truth in one place.
   */
  const pendingDiffs = useMemo(() => {
    const result: Array<{
      resource: BaselineResource;
      override: Record<string, unknown>;
      leafCount: number;
      parseError: string | null;
    }> = [];
    for (const resource of posture.resources) {
      // Aggregate resources are not customisable; they never appear in
      // the editor map and so contribute no diff.
      if (isAggregateKind(resource)) continue;
      const editor = editors[resource.graphEndpoint];
      if (!editor) continue;
      if (editor.parseError) {
        result.push({
          resource,
          override: {},
          leafCount: 0,
          parseError: editor.parseError,
        });
        continue;
      }
      const sparse = editor.parsed
        ? diffAgainstRecommendation(editor.parsed, resource.desired)
        : {};
      result.push({
        resource,
        override: sparse,
        leafCount: countOverrideLeaves({ [resource.graphEndpoint]: sparse }),
        parseError: null,
      });
    }
    return result;
  }, [editors, posture.resources]);

  const totalLeaves = pendingDiffs.reduce((sum, d) => sum + d.leafCount, 0);
  const hasParseErrors = pendingDiffs.some((d) => d.parseError);

  /**
   * Compare current editor diffs to the snapshot taken on open. True
   * when any resource's would-be-persisted override differs from what
   * the backend currently has. Drives the save-button enabled state
   * and the "Unsaved changes" indicator.
   */
  const hasUnsavedChanges = useMemo(() => {
    for (const diff of pendingDiffs) {
      const saved = savedSnapshot[diff.resource.graphEndpoint] ?? {};
      if (!shallowJsonEqual(diff.override, saved)) return true;
    }
    // Also dirty if a resource was in savedSnapshot but is no longer
    // in pendingDiffs (e.g. textarea cleared to recommendation).
    for (const endpoint of Object.keys(savedSnapshot)) {
      const stillTracked = pendingDiffs.some(
        (d) => d.resource.graphEndpoint === endpoint,
      );
      if (!stillTracked && Object.keys(savedSnapshot[endpoint]).length > 0) {
        return true;
      }
    }
    return false;
  }, [pendingDiffs, savedSnapshot]);

  /** Handle textarea edits with live JSON validation */
  const handleEdit = (graphEndpoint: string, text: string) => {
    setEditors((prev) => {
      const editor = prev[graphEndpoint];
      if (!editor) return prev;
      let parsed: Record<string, unknown> | null = null;
      let parseError: string | null = null;
      try {
        const candidate = JSON.parse(text);
        if (
          candidate &&
          typeof candidate === "object" &&
          !Array.isArray(candidate)
        ) {
          parsed = candidate as Record<string, unknown>;
        } else {
          parseError = "Top-level value must be a JSON object.";
        }
      } catch (err) {
        parseError = (err as Error).message;
      }
      return {
        ...prev,
        [graphEndpoint]: { text, parsed, parseError },
      };
    });
  };

  /** Reset one resource back to the shipped recommendation */
  const handleResetResource = (resource: BaselineResource) => {
    setEditors((prev) => ({
      ...prev,
      [resource.graphEndpoint]: makeEditorState(resource.desired),
    }));
  };

  /** Reset every resource in this posture */
  const handleResetAll = () => {
    setEditors((prev) => {
      const next = { ...prev };
      for (const resource of posture.resources) {
        next[resource.graphEndpoint] = makeEditorState(resource.desired);
      }
      return next;
    });
  };

  /**
   * Persist all resource overrides for this posture in a single PUT.
   *
   * Atomic save matters: an earlier implementation looped over
   * setResourceOverride, but each call captured a stale `map`
   * snapshot — so the second resource's save overwrote the first.
   * Building the full endpoint-keyed override map and handing it to
   * setPostureOverrides side-steps the closure race entirely.
   */
  const persistOverrides = async () => {
    // Compose the endpoint → sparse-override map. Resources with no
    // change drop out via the `> 0` guard, so the persisted block
    // only carries genuinely customised entries.
    const endpointOverrides: Record<string, Record<string, unknown>> = {};
    for (const diff of pendingDiffs) {
      if (diff.parseError) continue;
      if (Object.keys(diff.override).length === 0) continue;
      endpointOverrides[diff.resource.graphEndpoint] = diff.override;
    }

    try {
      await setPostureOverrides(category.id, posture.id, endpointOverrides);
      // Adopt the just-saved overrides as the new baseline so the
      // "Unsaved changes" indicator clears immediately. Even though
      // we close the sheet next, this also covers any future flow
      // where the sheet might stay open after save.
      const newSnapshot: Record<string, Record<string, unknown>> = {};
      for (const resource of posture.resources) {
        newSnapshot[resource.graphEndpoint] =
          endpointOverrides[resource.graphEndpoint] ?? {};
      }
      setSavedSnapshot(newSnapshot);
      toast.success(
        totalLeaves === 0
          ? "All overrides cleared — back to shipped recommendation."
          : `Saved ${totalLeaves} override${totalLeaves === 1 ? "" : "s"}.`,
      );
      onClose();
    } catch (err) {
      toast.error(`Could not save: ${getErrorMessage(err)}`);
    }
  };

  /** Save click — branches on tier for the T0 confirmation guard */
  const handleSaveClick = () => {
    if (hasParseErrors) {
      toast.error("Fix JSON errors before saving.");
      return;
    }
    if (category.tier === "T0" && totalLeaves > 0) {
      setPendingT0Confirm(true);
      return;
    }
    persistOverrides();
  };

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next: boolean) => !next && !isSaving && onClose()}
      >
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
        >
          <SheetHeader className="border-b p-4">
            <SheetTitle className="flex items-center gap-2">
              Customize · {category.displayName}
              <Badge variant="outline" className="text-[10px]">
                {posture.displayName}
              </Badge>
            </SheetTitle>
            <SheetDescription>
              Override the shipped recommendation for this tenant. Only the
              property values you actually change are persisted — every
              other property keeps tracking the recommended baseline.
            </SheetDescription>
          </SheetHeader>

          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {editHold && <p className="text-xs text-muted-foreground">{editHold}</p>}
            {/* Override summary strip — separates "currently active"
                (already saved) from "unsaved" (admin still needs to
                commit). The two states need distinct wording so admins
                don't think persisted overrides are still pending. */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {totalLeaves > 0 ? (
                <Badge
                  variant="outline"
                  className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
                >
                  {totalLeaves} override{totalLeaves === 1 ? "" : "s"} active
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300"
                >
                  Tracking shipped recommendation
                </Badge>
              )}
              {hasUnsavedChanges && (
                <Badge
                  variant="outline"
                  className="border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-300"
                >
                  Unsaved changes
                </Badge>
              )}
              {hasParseErrors && (
                <Badge
                  variant="outline"
                  className="border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
                >
                  JSON errors — fix before saving
                </Badge>
              )}
            </div>

            {/* T0 banner — visual reinforcement of the destructive guard */}
            {category.tier === "T0" && (
              <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-medium">
                    Tier 0 — Control plane category
                  </div>
                  Overrides on this category change controls that protect the
                  tenant against directory takeover. Document your reasoning
                  with the change ticket and re-verify after saving.
                </div>
              </div>
            )}

            {/* Per-resource editors */}
            {posture.resources.map((resource) => {
              // Aggregate resources are read-only in the customize
              // sheet — see the editor-state initialisation comment
              // above for the rationale.
              if (isAggregateKind(resource)) {
                return (
                  <div
                    key={resourceKey(resource)}
                    className="rounded-md border border-dashed bg-muted/20 p-3 text-xs text-muted-foreground"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {resource.displayName}
                      </span>
                      <Badge variant="outline" className="text-[10px]">
                        not customisable
                      </Badge>
                    </div>
                    <p className="mt-1">
                      Aggregate resources have no desired payload to edit —
                      they evaluate live tenant data with their own rules.
                      Adjust them on the matching domain page (/tiering/pim
                      for PIM, /tiering/ca for Conditional Access).
                    </p>
                  </div>
                );
              }
              const editor = editors[resource.graphEndpoint];
              const diff = pendingDiffs.find(
                (d) => d.resource.graphEndpoint === resource.graphEndpoint,
              );
              const isExpanded = expanded[resource.graphEndpoint] ?? false;
              if (!editor) return null;
              return (
                <div
                  key={resource.graphEndpoint}
                  className="rounded-md border"
                >
                  {/* Header row — collapsible */}
                  <button
                    type="button"
                    className="flex w-full items-center justify-between gap-2 p-3 text-left hover:bg-muted/40"
                    onClick={() =>
                      setExpanded((prev) => ({
                        ...prev,
                        [resource.graphEndpoint]: !isExpanded,
                      }))
                    }
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0" />
                      )}
                      <span className="text-sm font-medium">
                        {resource.displayName}
                      </span>
                      {diff && diff.leafCount > 0 && (
                        <Badge
                          variant="outline"
                          className="border-amber-300 bg-amber-50 text-[10px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
                        >
                          {diff.leafCount} override
                          {diff.leafCount === 1 ? "" : "s"}
                        </Badge>
                      )}
                      {editor.parseError && (
                        <Badge
                          variant="outline"
                          className="border-red-300 bg-red-50 text-[10px] text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
                        >
                          JSON error
                        </Badge>
                      )}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="space-y-2 border-t p-3">
                      <div className="font-mono text-[10px] text-muted-foreground">
                        PATCH {resource.beta ? "beta " : ""}{resource.graphEndpoint}
                      </div>

                      {/* Recommendation reference (always shown for context) */}
                      <details className="rounded border bg-muted/30 text-xs">
                        <summary className="cursor-pointer px-2 py-1 font-medium">
                          Shipped recommendation
                        </summary>
                        <pre className="overflow-x-auto px-2 pb-2 font-mono text-[11px]">
                          {JSON.stringify(resource.desired, null, 2)}
                        </pre>
                      </details>

                      {/* The actual editor */}
                      <div>
                        <Textarea
                          value={editor.text}
                          // Read-only, not disabled: an Operator can still read and copy the JSON.
                          readOnly={editHold !== null}
                          onChange={(e) =>
                            handleEdit(resource.graphEndpoint, e.target.value)
                          }
                          spellCheck={false}
                          className={`min-h-[180px] font-mono text-[12px] ${
                            editor.parseError
                              ? "border-red-300 dark:border-red-900"
                              : ""
                          }`}
                        />
                        {editor.parseError && (
                          <p className="mt-1 flex items-start gap-1 text-xs text-red-700 dark:text-red-400">
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                            {editor.parseError}
                          </p>
                        )}
                      </div>

                      <div className="flex justify-end">
                        <DisabledReason reason={editHold}>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleResetResource(resource)}
                            disabled={editHold !== null}
                          >
                            <RotateCcw className="mr-1 h-3 w-3" />
                            Reset this resource
                          </Button>
                        </DisabledReason>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <Separator />

          <SheetFooter className="flex flex-col gap-2 border-t p-4 sm:flex-row sm:justify-between">
            <DisabledReason reason={editHold}>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleResetAll}
                disabled={isSaving || editHold !== null}
              >
                <RotateCcw className="mr-1.5 h-4 w-4" />
                Reset all
              </Button>
            </DisabledReason>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={onClose}
                disabled={isSaving}
              >
                Cancel
              </Button>
              <DisabledReason reason={saveHold}>
                <Button
                  onClick={handleSaveClick}
                  disabled={isSaving || hasParseErrors || !hasUnsavedChanges || saveHold !== null}
                  title={
                    hasUnsavedChanges
                      ? "Persist your changes to the backend"
                      : "No changes to save"
                  }
                >
                  {isSaving ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Save className="mr-1.5 h-4 w-4" />
                  )}
                  {hasUnsavedChanges ? "Save changes" : "Saved"}
                </Button>
              </DisabledReason>
            </div>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      {/* T0 destructive confirmation overlay */}
      <AlertDialog
        open={pendingT0Confirm}
        onOpenChange={(next) => !next && setPendingT0Confirm(false)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-red-600" />
              Override a Tier 0 control?
            </AlertDialogTitle>
            <AlertDialogDescription>
              You are about to persist {totalLeaves} override
              {totalLeaves === 1 ? "" : "s"} on{" "}
              <span className="font-medium">{category.displayName}</span>{" "}
              ({posture.displayName}). T0 categories protect the tenant
              against directory takeover — every divergence from the
              recommendation should be deliberate and auditable.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {/* Summary of what's being persisted */}
          <ul className="max-h-48 overflow-y-auto rounded border bg-muted/30 p-2 text-xs">
            {pendingDiffs
              .filter((d) => d.leafCount > 0)
              .map((d) => (
                <li key={d.resource.graphEndpoint} className="mb-1">
                  <span className="font-medium">{d.resource.displayName}</span>{" "}
                  <span className="text-muted-foreground">
                    · {d.leafCount} leaf{d.leafCount === 1 ? "" : "s"}
                  </span>
                </li>
              ))}
          </ul>

          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setPendingT0Confirm(false);
                persistOverrides();
              }}
            >
              Save T0 overrides
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

// ── Local helpers (kept private to avoid re-exporting from the postureOverrides module) ──

/** Plain-object guard (rejects arrays and null) */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

/**
 * Structural equality for two override objects. We round-trip via
 * JSON.stringify because override shapes only ever contain JSON-safe
 * values (booleans, numbers, strings, arrays of those, nested
 * objects). The string compare handles key-order divergence by
 * walking object keys deterministically.
 */
function shallowJsonEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}

/** Recursively sort object keys so JSON.stringify produces a stable form */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Deep merge — same semantics as the helper in postureOverrides.ts but
 * inlined here so the Sheet doesn't need to import a private export.
 */
function deepMerge(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...target };
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = result[key];
    if (isPlainObject(sv) && isPlainObject(tv)) {
      result[key] = deepMerge(tv, sv);
    } else {
      result[key] = sv;
    }
  }
  return result;
}
