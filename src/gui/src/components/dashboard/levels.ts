import { Brush, OctagonAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Level } from "@/lib/dashboard/tiles";

/**
 * How each level of "Needs attention" looks (spec dashboard-priorities,
 * decision 15): Critical red, High amber, Clean up neutral, always with its
 * label and icon so colour is never the only signal. Red matches the T0 tier
 * colour on purpose: Critical holds T0 findings only.
 */
export const LEVEL_UI: Record<
  Level,
  {
    label: string;
    icon: LucideIcon;
    text: string;
    dot: string;
    border: string;
    /**
     * A finding card's tinted surface (border and background). Its dark
     * border outranks a plain `border-l-*`, so `border` repeats it under dark.
     */
    surface: string;
    /** A status tile's top stripe. */
    accent: string;
    empty: string;
  }
> = {
  critical: {
    label: "Critical",
    icon: OctagonAlert,
    text: "text-red-700 dark:text-red-300",
    dot: "bg-red-500",
    border: "border-l-red-500 dark:border-l-red-500",
    surface: "border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/30",
    accent: "border-t-red-500",
    empty: "Nothing critical",
  },
  high: {
    label: "High",
    icon: TriangleAlert,
    text: "text-amber-700 dark:text-amber-300",
    dot: "bg-amber-500",
    border: "border-l-amber-500 dark:border-l-amber-500",
    surface: "border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30",
    accent: "border-t-amber-500",
    empty: "Nothing high",
  },
  cleanup: {
    label: "Clean up",
    icon: Brush,
    text: "text-slate-700 dark:text-slate-300",
    dot: "bg-slate-400",
    border: "border-l-slate-400 dark:border-l-slate-400",
    surface: "border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40",
    accent: "border-t-slate-400",
    empty: "Nothing to clean up",
  },
};
