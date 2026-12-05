/**
 * The shared frame around one configurable naming convention.
 *
 * Both convention editors need the same three things: a heading, a
 * Recommended/Customised badge with the matching Reset or Customise action,
 * and a list of structural errors. Duplicating that was how the two drifted
 * apart the first time — the badge colours and the reset semantics have to
 * mean the same thing in both, or "Recommended" stops being trustworthy.
 *
 * `null` is the not-customised state throughout, so Reset is a plain
 * `onChange(null)` and the shipped default flows back in on the next read.
 */

import type { ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

interface Props {
  title: string;
  description: ReactNode;
  /** False means "following the shipped recommendation". */
  isCustomised: boolean;
  /** Drop the override and go back to the shipped recommendation. */
  onReset: () => void;
  /** Seed an override from a copy of the shipped recommendation. */
  onCustomise: () => void;
  /** Structural problems that must block the save. */
  errors: string[];
  children?: ReactNode;
}

export function ConventionSection({
  title,
  description,
  isCustomised,
  onReset,
  onCustomise,
  errors,
  children,
}: Props) {
  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label className="text-sm font-medium">{title}</Label>
          <p className="max-w-2xl text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge
            variant="outline"
            className={
              isCustomised
                ? "border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-700 dark:bg-amber-900/30 dark:text-amber-300"
                : "border-emerald-300 bg-emerald-100 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300"
            }
          >
            {isCustomised ? "Customised" : "Recommended"}
          </Badge>
          {isCustomised ? (
            <Button type="button" variant="ghost" size="sm" onClick={onReset}>
              <RotateCcw className="mr-1.5 h-3 w-3" />
              Reset
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={onCustomise}>
              Customise
            </Button>
          )}
        </div>
      </div>

      {children}

      {errors.length > 0 && (
        <div className="space-y-0.5 rounded-md border border-destructive/40 bg-destructive/5 p-2">
          {errors.map((e, i) => (
            <p key={i} className="text-xs text-destructive">
              {e}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
