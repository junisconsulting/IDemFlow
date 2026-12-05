import { Link } from "react-router-dom";
import { CheckCircle2, Info } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { lowerBound, type LevelView, type Row } from "@/lib/dashboard/tiles";
import { LEVEL_UI } from "@/components/dashboard/levels";

/** How many names a row shows (decision 17). */
const NAMES = 3;

/**
 * One kind of finding (decisions 16-20) as a card tinted in its level's
 * colour: count, label with its threshold, its detail line where it has one
 * (configuration drift's "since … · checked …"), up to three names, the verb that
 * opens the list, and an info icon whose one sentence says why it matters.
 */
function FindingCard({ row }: { row: Row }) {
  if (row.state !== "ok") return null;
  const names = row.entries.slice(0, NAMES).map((e) => e.name).join(", ");
  // A count with objects it could not judge is a lower bound: "3+" (decision 23).
  const bound = lowerBound(row);
  const ui = LEVEL_UI[row.level];
  return (
    <li className={`flex flex-col gap-3 rounded-lg border border-l-4 p-3 ${ui.surface} ${ui.border}`}>
      <div className="flex items-start gap-3">
        <span className="text-2xl font-semibold leading-none tabular-nums" title={bound} aria-label={bound}>
          {row.count}
          {bound && "+"}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-medium">
            {row.label}
            {row.threshold && <span className="font-normal text-foreground/75"> ({row.threshold})</span>}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className="ml-1.5 inline-flex align-middle text-muted-foreground hover:text-foreground"
                  aria-label={`Why this matters: ${row.label}`}
                >
                  <Info className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">{row.why}</TooltipContent>
            </Tooltip>
          </p>
          {row.detail && <p className="text-xs text-foreground/75">{row.detail}</p>}
          <p className="line-clamp-2 text-xs text-foreground/75" title={names}>
            {names}
          </p>
        </div>
      </div>
      <Button asChild variant="outline" size="sm" className="mt-auto self-end">
        <Link to={row.link}>{row.verb}</Link>
      </Button>
    </li>
  );
}

/**
 * One level (decision 21): its rows; without a finding a green line when it
 * was read completely, "Loading…" while a read runs, else a grey "Not fully
 * checked yet" — never the check while something is missing.
 */
function LevelSection({ view }: { view: LevelView }) {
  const ui = LEVEL_UI[view.level];
  const Icon = ui.icon;
  const heading = (
    <span className={`flex items-center gap-2 text-sm font-semibold ${ui.text}`}>
      <Icon className="h-4 w-4" aria-hidden="true" />
      {ui.label}
    </span>
  );
  if (view.rows.length === 0)
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {heading}
        {view.loading ? (
          <span className="text-sm text-foreground/75">Loading…</span>
        ) : view.complete ? (
          <span className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            {ui.empty}
          </span>
        ) : (
          <span className="text-sm text-foreground/60">Not fully checked yet</span>
        )}
      </div>
    );
  return (
    <section className="space-y-2" aria-label={ui.label}>
      {heading}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {view.rows.map((row) => (
          <FindingCard key={row.id} row={row} />
        ))}
      </ul>
      {view.loading && <p className="text-sm text-foreground/75">Loading…</p>}
    </section>
  );
}

/** "Needs attention" (decisions 15-21): the start page's to-do list, most urgent level first. */
export function NeedsAttention({ levels }: { levels: LevelView[] }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Needs attention</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {levels.map((view) => (
          <LevelSection key={view.level} view={view} />
        ))}
      </CardContent>
    </Card>
  );
}
