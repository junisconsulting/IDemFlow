/**
 * EmailTemplateList — master-detail sidebar for the email-template editor.
 *
 * Replaces the horizontal tab bar, which did not scale past a handful of
 * templates: with 30+ templates the tabs either overflowed off-screen or
 * wrapped into an unreadable block. Here templates are grouped by their
 * lifecycle `category` and can be filtered with a free-text search, so the
 * picker stays usable whether the tenant has 7 templates or 50.
 */

import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { NotificationTemplate } from "@/types/notificationTemplate";

/** Fallback bucket for templates the backend did not categorize. */
const UNCATEGORIZED = "Other";

export interface EmailTemplateListProps {
  /** All templates, keyed by template key (server insertion order). */
  templates: Record<string, NotificationTemplate>;
  /** Key of the currently open template. */
  selectedKey: string;
  /** Called when the admin picks a different template. */
  onSelect: (key: string) => void;
}

export function EmailTemplateList({
  templates,
  selectedKey,
  onSelect,
}: EmailTemplateListProps) {
  const [query, setQuery] = useState("");

  // Group the (filtered) templates by category. A Map preserves insertion
  // order, so both categories and the templates inside them keep the
  // deliberate lifecycle ordering defined by the backend defaults.
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byCategory = new Map<string, NotificationTemplate[]>();
    for (const tpl of Object.values(templates)) {
      if (
        q &&
        !tpl.name.toLowerCase().includes(q) &&
        !tpl.description.toLowerCase().includes(q)
      ) {
        continue;
      }
      const cat = tpl.category || UNCATEGORIZED;
      const list = byCategory.get(cat);
      if (list) list.push(tpl);
      else byCategory.set(cat, [tpl]);
    }
    return [...byCategory.entries()];
  }, [templates, query]);

  const totalMatches = groups.reduce((n, [, items]) => n + items.length, 0);

  return (
    <div className="md:w-72 md:shrink-0">
      <div className="rounded-lg border">
        {/* Search — filters by template name and description */}
        <div className="border-b p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search templates..."
              aria-label="Search templates"
              className="pl-8"
            />
          </div>
        </div>

        {/* Grouped, scrollable template list. The items are plain buttons
            (natively Tab-focusable, Enter/Space-activatable) — no listbox
            role, which would promise arrow-key navigation we do not need. */}
        <div className="max-h-[460px] overflow-y-auto p-2 md:max-h-[600px]">
          {totalMatches === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">
              No templates match “{query}”.
            </p>
          ) : (
            groups.map(([category, items]) => (
              <div key={category} className="mb-3 last:mb-0">
                <div className="px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {category}
                </div>
                <div className="space-y-0.5">
                  {items.map((tpl) => {
                    const isSelected = tpl.key === selectedKey;
                    return (
                      <button
                        key={tpl.key}
                        type="button"
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => onSelect(tpl.key)}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                          isSelected
                            ? "bg-muted font-medium text-foreground"
                            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                        }`}
                      >
                        <span className="min-w-0 flex-1 truncate">
                          {tpl.name}
                        </span>
                        {tpl.isCustomized && (
                          <>
                            <span
                              aria-hidden="true"
                              title="Customized — differs from the shipped default"
                              className="h-2 w-2 shrink-0 rounded-full bg-primary"
                            />
                            <span className="sr-only">(customized)</span>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
