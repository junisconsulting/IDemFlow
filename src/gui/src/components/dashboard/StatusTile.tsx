import { Link } from "react-router-dom";
import { ChevronRight, Hourglass, KeyRound, UserCog, UserX, type LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { TierBadge } from "@/components/tiering/TierBadge";
import type { StatusTile as Tile, StatusTileId } from "@/lib/dashboard/tiles";
import { LEVEL_UI } from "@/components/dashboard/levels";

/** Each tile's title and icon (decision 27); Tier 0 shows the tier badge instead of an icon. */
const TILE_HEAD: Record<StatusTileId, { title: string; icon?: LucideIcon }> = {
  tier0: { title: "Tier 0" },
  unused: { title: "Unused", icon: Hourglass },
  owners: { title: "Without an owner", icon: UserX },
  expiring: { title: "Expiring", icon: KeyRound },
  adminAccounts: { title: "Admin accounts", icon: UserCog },
};

/** The tile's top stripe, the colour of its dot; none while it loads. */
function accent(tile: Tile): string {
  if (tile.state === "findings" && tile.level) return LEVEL_UI[tile.level].accent;
  if (tile.state === "allGood") return "border-t-emerald-500";
  return tile.state === "loading" ? "border-t-transparent" : "border-t-slate-300 dark:border-t-slate-600";
}

/** The tile's dot and its one line (decision 28). */
function Status({ tile }: { tile: Tile }) {
  if (tile.state === "loading") return <span aria-label="Loading" className="text-lg font-semibold text-foreground/75">…</span>;
  const [dot, text] =
    tile.state === "findings" && tile.level
      ? [LEVEL_UI[tile.level].dot, `${tile.count}${tile.lowerBound ? "+" : ""} ${LEVEL_UI[tile.level].label.toLowerCase()}`]
      : tile.state === "allGood"
        ? ["bg-emerald-500", "All good"]
        : ["bg-slate-300 dark:bg-slate-600", "Not fully checked"];
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
      <span className="text-lg font-semibold">{text}</span>
      {tile.unchecked && <span className="text-xs text-foreground/60">not fully checked</span>}
    </span>
  );
}

/**
 * A compact status tile (decisions 27-29): one line for its area. A click
 * opens its list; a tile whose number spans several lists breaks it down
 * instead, one link per row behind it.
 */
export function StatusTile({ tile }: { tile: Tile }) {
  const { title, icon: Icon } = TILE_HEAD[tile.id];
  const body = (
    <Card className={`h-full border-t-4 py-4 ${accent(tile)} ${tile.parts ? "" : "transition-colors hover:bg-muted/50"}`}>
      <CardContent className="space-y-1.5 px-4">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">{title}</span>
          {Icon ? <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> : <TierBadge tier="t0" />}
        </div>
        <Status tile={tile} />
        {tile.context && <p className="text-xs text-foreground/75">{tile.context}</p>}
        {tile.parts && (
          <ul className="space-y-0.5 pt-1">
            {tile.parts.map((part) => (
              <li key={part.id}>
                <Link
                  to={part.link}
                  className="flex items-center gap-2 rounded text-xs text-foreground/75 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="w-7 shrink-0 text-right font-semibold tabular-nums" title={part.lowerBound} aria-label={part.lowerBound}>
                    {part.count}
                    {part.lowerBound && "+"}
                  </span>
                  <span className="min-w-0 flex-1">{part.label}</span>
                  <ChevronRight className="h-3 w-3 shrink-0" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
  if (tile.parts) return body;
  return (
    <Link to={tile.link} className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {body}
    </Link>
  );
}
