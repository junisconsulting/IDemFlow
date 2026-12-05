import { useState } from "react";
import { Library } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { BaselineCatalogCard } from "@/components/baselines/BaselineCatalogCard";
import { BaselineCategoryList } from "@/components/baselines/BaselineCategoryList";
import { POSTURE_CATALOG, CATEGORY_BY_ID } from "@/lib/baselines/postureCatalog";

/**
 * /configuration/baselines — opinionated posture catalog.
 *
 * Categories are rendered top-to-bottom in tier order (T0 first). Each
 * category card lets the admin:
 *   - Pick the active posture from a radio list
 *   - Verify the active posture against the live tenant
 *   - Apply remediation (from inside the verify dialog)
 *
 * The active-posture selection is persisted via useActivePostures
 * (server-side in posture-overrides.json).
 */
export function BaselinesPage() {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(
    POSTURE_CATALOG[0].id,
  );
  const selectedCategory = CATEGORY_BY_ID[selectedCategoryId];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Baselines"
        count={POSTURE_CATALOG.length}
      />

      <p className="max-w-3xl text-sm text-muted-foreground">
        Pick an active posture per category. Verify and apply run directly
        against Microsoft Graph using your delegated permissions — no
        background polling cycle, no setup, no schema translation. The
        Drift Overview page shows the live status of every active posture
        in one place.
      </p>

      {/* Engine awareness banner */}
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 p-3 text-xs">
          <Library className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-muted-foreground">Engine:</span>
          <Badge variant="secondary" className="text-xs">
            Direct Microsoft Graph (live verify + apply)
          </Badge>
          <Badge variant="outline" className="text-xs">
            Per-resource minimal scopes (consent on first use)
          </Badge>
          <Badge variant="outline" className="text-xs">
            Read & PATCH gated by your delegated directory roles
          </Badge>
        </CardContent>
      </Card>

      <div className="flex gap-6 items-start">
        {/* Left panel: navigation list */}
        <div className="w-72 shrink-0 sticky top-4 self-start">
          <BaselineCategoryList
            categories={POSTURE_CATALOG}
            selectedId={selectedCategoryId}
            onSelect={setSelectedCategoryId}
          />
        </div>

        {/* Right panel: detail card */}
        <div className="flex-1 min-w-0">
          <BaselineCatalogCard
            key={selectedCategoryId}
            category={selectedCategory}
          />
        </div>
      </div>
    </div>
  );
}
