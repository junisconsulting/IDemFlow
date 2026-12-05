import { useMemo, useState } from "react";
import {
  AppWindow,
  ExternalLink,
  Layers,
  Shield,
  Fingerprint,
  Globe,
  ShieldCheck,
  SlidersHorizontal,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { VerifyBaselineDialog } from "@/components/baselines/VerifyBaselineDialog";
import { CustomizePostureSheet } from "@/components/baselines/CustomizePostureSheet";
import { useActivePostures } from "@/hooks/useActivePostures";
import { usePostureOverrides } from "@/hooks/usePostureOverrides";
import { useIsIdemflowAdmin } from "@/hooks/useIsIdemflowAdmin";
import { countOverrideLeaves } from "@/lib/baselines/postureOverrides";
import type { BaselineCategory, BaselinePosture } from "@/types/baselines";

interface BaselineCatalogCardProps {
  category: BaselineCategory;
}

/** Tier visual styling — mirrors the convention used on the Tiering pages */
const TIER_TONE: Record<BaselineCategory["tier"], string> = {
  T0: "border-red-300 bg-red-100 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300",
  T1: "border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300",
  T2: "border-blue-300 bg-blue-100 text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300",
};

/** Style → tone mapping for the posture pills */
const STYLE_TONE: Record<BaselinePosture["style"], string> = {
  restrictive:
    "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
  balanced:
    "border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300",
  permissive:
    "border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300",
};

/**
 * Whitelist of category icons we ship. The catalog stores icon names as
 * strings so types/baselines.ts doesn't need to import lucide-react.
 * Defaults to ShieldCheck on unknown names.
 */
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  AppWindow,
  Shield,
  Fingerprint,
  Globe,
  ShieldCheck,
};

function pickIcon(name: string): LucideIcon {
  return CATEGORY_ICONS[name] ?? ShieldCheck;
}

/**
 * One catalog card per category. The card surfaces:
 *   - Category metadata (name, summary, tier)
 *   - All postures as radio buttons — admin clicks one to make it active
 *   - The active posture's rationale + reference links
 *   - "Verify now" CTA which opens VerifyBaselineDialog scoped to the
 *     active posture
 *
 * Clicking a posture immediately persists it via useActivePostures so
 * the unified Drift Overview reflects the change without a round-trip.
 */
export function BaselineCatalogCard({ category }: BaselineCatalogCardProps) {
  const postures = useActivePostures();
  const { activePostureIds, setActivePosture } = postures;
  const { getOverridesForPosture } = usePostureOverrides();
  // The choice is instance-wide and the backend takes it from Admins only.
  const isAdmin = useIsIdemflowAdmin();
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const Icon = pickIcon(category.icon);

  const activePostureId =
    activePostureIds[category.id] ?? category.defaultPostureId;
  const activePosture = useMemo(
    () =>
      category.postures.find((p) => p.id === activePostureId) ??
      category.postures[0],
    [activePostureId, category.postures],
  );

  // Count of admin-customised leaves on the active posture. Drives the
  // "X overrides active" badge so admins see customised categories at
  // a glance without opening the customize sheet.
  const overrideCount = useMemo(
    () =>
      countOverrideLeaves(
        getOverridesForPosture(category.id, activePosture.id),
      ),
    [getOverridesForPosture, category.id, activePosture.id],
  );

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Icon className="h-4 w-4 text-primary" />
            {category.displayName}
          </CardTitle>
          <div className="flex flex-wrap items-center gap-1">
            {overrideCount > 0 && (
              <Badge
                variant="outline"
                className="border-amber-300 bg-amber-50 text-[10px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-300"
                title="This posture has admin overrides on top of the shipped recommendation"
              >
                {overrideCount} override{overrideCount === 1 ? "" : "s"}
              </Badge>
            )}
            <Badge variant="outline" className={`text-xs ${TIER_TONE[category.tier]}`}>
              {category.tier}
            </Badge>
          </div>
        </div>
        <CardDescription>{category.summary}</CardDescription>
      </CardHeader>

      <CardContent className="flex-1 space-y-3">
        {/* Posture selector — radio-button-like rows */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-muted-foreground">
            Postures (pick one as active):
          </div>
          {!isAdmin && (
            <p className="text-xs text-muted-foreground">
              Only IDemFlow Admins can change this.
            </p>
          )}
          <ul className="space-y-1.5">
            {category.postures.map((posture) => {
              const isActive = posture.id === activePosture.id;
              return (
                <li key={posture.id}>
                  <label
                    className={`flex items-start ${isAdmin ? "cursor-pointer" : "cursor-default"} gap-2 rounded-md border p-2 transition-colors ${
                      isActive
                        ? "border-primary bg-primary/5"
                        : "hover:bg-muted/50"
                    }`}
                  >
                    <input
                      type="radio"
                      name={`posture-${category.id}`}
                      value={posture.id}
                      checked={isActive}
                      disabled={!isAdmin}
                      onChange={() => setActivePosture(category.id, posture.id)}
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">
                          {posture.displayName}
                        </span>
                        <Badge
                          variant="outline"
                          className={`text-[10px] ${STYLE_TONE[posture.style]}`}
                        >
                          {posture.style}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {posture.summary}
                      </p>
                    </div>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Active-posture metadata: resource counts and reference links */}
        <Separator />
        <div className="space-y-2">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-1">
              <Layers className="h-3 w-3" />
              {activePosture.resources.length} resource
              {activePosture.resources.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="flex flex-wrap gap-1">
            {activePosture.resources.map((r) => (
              <Badge
                key={r.graphEndpoint}
                variant="outline"
                className="text-[10px]"
              >
                {r.displayName}
              </Badge>
            ))}
          </div>

          {activePosture.references.length > 0 && (
            <ul className="space-y-1 text-xs">
              {activePosture.references.map((ref) => (
                <li key={ref.url}>
                  <a
                    href={ref.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    {ref.label}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>

      <CardFooter className="flex-col items-stretch gap-2">
        <div className="flex flex-wrap gap-2">
          <VerifyBaselineDialog
            category={category}
            posture={activePosture}
            activePostureRead={postures}
            triggerLabel={`Verify`}
          />
          <Button
            variant="outline"
            onClick={() => setCustomizeOpen(true)}
            title="Override individual property values for this tenant"
          >
            <SlidersHorizontal className="mr-1.5 h-4 w-4" />
            Customize
          </Button>
        </div>
        <p className="text-[10px] text-muted-foreground">
          Verify on demand — apply remediation from inside the verify view.
          Customize to override individual values for this tenant.
        </p>
      </CardFooter>

      <CustomizePostureSheet
        category={category}
        posture={activePosture}
        open={customizeOpen}
        onClose={() => setCustomizeOpen(false)}
      />
    </Card>
  );
}
