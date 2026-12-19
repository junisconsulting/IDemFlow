# Design System — IDemFlow UI

This document defines the visual design language, color tokens, layout architecture,
component patterns, accessibility standards, and UX rules used throughout IDemFlow.

It serves two audiences:
- **Internal reference** — the canonical source for tokens, component classes, and A11y rules.
- **Portability guide** — enough detail to reproduce the look & feel 1:1 in a separate app
  (see [Adoption Checklist for a New App](#adoption-checklist-for-a-new-app)).

---

## Tech Stack

| Area | Choice |
| --- | --- |
| Framework | React 18 + Vite 6 |
| Language | TypeScript 5.8 (strict mode, no `any`) |
| Styling | Tailwind CSS 4 (CSS-first, no `tailwind.config.js`) |
| Components | shadcn/ui — style `new-york`, base color `zinc`, CSS variables |
| Icons | Lucide React |
| Toasts | Sonner |
| Tables | TanStack Table v8 |
| Routing | react-router-dom 7 |
| Class utility | `clsx` + `tailwind-merge` (combined in `cn()`) |
| Variants | `class-variance-authority` (cva) |

**Path alias:** `@/` → `./src/` (configured in `tsconfig.app.json` + `vite.config.ts`).

shadcn/ui components are **source-owned** — they live under `src/components/ui/` in the
repo, not as an npm package. Add new ones via `npx shadcn@latest add <component>`.

---

## Color System (OKLCH)

All colors use the OKLCH color space (Lightness, Chroma, Hue). This space provides:
- **Perceptual uniformity**: lightness (L) directly maps to perceived brightness
- **Device independence**: consistent appearance across displays
- **Dark mode support**: simple lightness inversion maintains readability

The base palette is intentionally **neutral grey** (Chroma 0) — a deliberately
restrained, neutral appearance with no brand hue. Accent color enters only via the
tier/status system and chart tokens.

### CSS Custom Properties

All color tokens are defined in `src/gui/src/index.css` and automatically bridged into
Tailwind CSS via `@theme inline` (which registers each token as `--color-*`, so
utilities like `bg-background`, `text-muted-foreground`, `border-border` work directly).

#### Light Mode (`:root`)

| Token | Value | Hex approx. | Use |
|---|---|---|---|
| `--background` | `oklch(0.965 0 0)` | `#f7f7f7` | Page/screen background |
| `--foreground` | `oklch(0.145 0 0)` | `#242424` | Primary text (body, headings) |
| `--card` | `oklch(1 0 0)` | `#ffffff` | Card/panel backgrounds |
| `--card-foreground` | `oklch(0.145 0 0)` | `#242424` | Text on cards |
| `--popover` / `-foreground` | `oklch(1 0 0)` / `oklch(0.145 0 0)` | `#ffffff` / `#242424` | Popover, dropdown, tooltip |
| `--primary` | `oklch(0.205 0 0)` | `#303030` | Brand color (active states, primary buttons) |
| `--primary-foreground` | `oklch(0.985 0 0)` | `#fafafa` | Text on primary |
| `--secondary` | `oklch(0.925 0 0)` | `#ececec` | Secondary action backgrounds |
| `--secondary-foreground` | `oklch(0.205 0 0)` | `#303030` | Text on secondary |
| `--muted` | `oklch(0.925 0 0)` | `#ececec` | Secondary backgrounds (zebra stripes, hover states) |
| `--muted-foreground` | `oklch(0.48 0 0)` | `#7a7a7a` | Deemphasized text (subtitles, icons) — ⚠️ contrast 3.8:1 |
| `--accent` / `-foreground` | `oklch(0.925 0 0)` / `oklch(0.205 0 0)` | `#ececec` / `#303030` | Hover accent |
| `--destructive` | `oklch(0.577 0.245 27.325)` | `#d32f2f` | Delete/remove actions, errors |
| `--destructive-foreground` | `oklch(0.985 0 0)` | `#fafafa` | Text on destructive |
| `--border` | `oklch(0.72 0 0)` | `#b8b8b8` | Borders, dividers |
| `--input` | `oklch(0.72 0 0)` | `#b8b8b8` | Input field borders |
| `--ring` | `oklch(0.708 0 0)` | `#b3b3b3` | Focus ring |
| `--radius` | `0.625rem` | — | Base corner radius (10 px) |

#### Dark Mode (`.dark`)

The `.dark` class is toggled on `document.documentElement` via the `ThemeProvider`
(see [Dark Mode Switcher](#dark-mode-switcher)).

| Token | Value | Hex approx. | Use |
|---|---|---|---|
| `--background` | `oklch(0.11 0 0)` | `#1a1a1a` | Page/screen background (darkest) |
| `--foreground` | `oklch(0.985 0 0)` | `#fafafa` | Primary text |
| `--card` / `--popover` | `oklch(0.18 0 0)` | `#2d2d2d` | Card/panel/popover backgrounds |
| `--primary` | `oklch(0.985 0 0)` | `#fafafa` | Brand color (inverted from light mode) |
| `--primary-foreground` | `oklch(0.205 0 0)` | `#303030` | Text on primary |
| `--secondary` / `--muted` / `--accent` | `oklch(0.245 0 0)` | `#3f3f3f` | Secondary/muted/accent backgrounds |
| `--muted-foreground` | `oklch(0.72 0 0)` | `#b8b8b8` | Deemphasized text |
| `--destructive` | `oklch(0.396 0.141 25.723)` | — | Delete/remove actions, errors |
| `--border` / `--input` | `oklch(0.32 0 0)` | — | Borders, input field borders |
| `--ring` | `oklch(0.439 0 0)` | — | Focus ring |

### Sidebar Tokens (separate set)

The sidebar has its own token set (`--sidebar`, `--sidebar-foreground`,
`--sidebar-primary`, `--sidebar-accent`, `--sidebar-border`, `--sidebar-ring`) so it can
easily stand apart from the content area.

| Token | Light | Dark |
|---|---|---|
| `--sidebar` | `oklch(0.975 0 0)` (`#fafafa`) | `oklch(0.15 0 0)` (`#252525`) |
| `--sidebar-foreground` | `oklch(0.145 0 0)` | `oklch(0.985 0 0)` |

### Chart Colors

5 chart tokens (`--chart-1` … `--chart-5`). Light mode uses warm earth tones; dark mode
uses vivid, saturated colors (blue/violet/green/orange).

### Elevation Hierarchy (Light Mode)

The background, sidebar, and card tokens create a subtle 3-step visual depth without
harsh shadows:

```
background    oklch(0.965)  ← lightest (page)
sidebar       oklch(0.975)  ← slightly lighter (panel)
card          oklch(1.0)    ← white (highest elevation)
```

### Radius Scale

```
--radius-sm: calc(var(--radius) - 4px)   /*  6px */
--radius-md: calc(var(--radius) - 2px)   /*  8px */
--radius-lg: var(--radius)               /* 10px */
--radius-xl: calc(var(--radius) + 4px)   /* 14px */
```

### Typography

- **Font family:** `"Inter", ui-sans-serif, system-ui, -apple-system, sans-serif` (set on `body`).
- No dedicated mono font — `font-mono` falls back to the Tailwind default (used for IDs/versions).

### Complete `index.css` Setup

```css
@import "tailwindcss";

@custom-variant dark (&:is(.dark *));

:root {
  --radius: 0.625rem;
  /* ... all light tokens (see tables above) ... */
}

.dark {
  /* ... all dark tokens ... */
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  /* ... every token mapped as --color-*, plus --radius-sm/md/lg/xl ... */
}

@layer base {
  * { @apply border-border; }
  body {
    @apply bg-background text-foreground;
    font-family: "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif;
  }
}

@layer components {
  .section-container {
    @apply space-y-6 rounded-lg border-2 bg-white p-4 dark:bg-neutral-900/40;
  }
  .section-title { @apply text-lg font-bold text-foreground; }
  .save-bar     { @apply flex items-center justify-end gap-3 border-t-2 pt-6; }
}
```

---

## Tier Classification Colors

Tier colors are defined in `src/gui/src/lib/tiers.ts` and represent the tiers of
Entra roles and Microsoft Graph application permissions in IDemFlow's tier data. The
same Red/Amber/Blue structure is reusable as a generic 3-step severity system in any app.

- **T0** (red): T0 — Path to Global Admin
- **T1** (amber): T1 — Privileged, no path to Global Admin of its own
- **T2** (blue): T2 — Limited or read-only

Badges render through `TierBadge` and `AzureLevelBadge`
(`src/gui/src/components/tiering/TierBadge.tsx`), which also cover the two states without
a tier: **Unclassified** (no rule could judge it, or the tier data does not list it) and **Unknown** (an input the
tier depends on could not be read) both use the plain `outline` badge with no tier color,
so neither can be mistaken for T2.

### Azure levels (`AZURE_LEVEL_BADGE`)

Azure roles have IDemFlow's own three levels (ADR 0018), relative to the scope of the
assignment. They are called "Level", never "Tier", and never borrow the T0–T2 labels;
the badges reuse the `TIER_BADGE` classes, with `AZURE_LEVEL_DESCRIPTION` as the tooltip.

| Azure level | Label (`AZURE_LEVEL_LABEL`) | Classes |
|---|---|---|
| **0** | Azure Level 0 · controls access | `TIER_BADGE.t0` (red) |
| **1** | Azure Level 1 · operates the workload | `TIER_BADGE.t1` (amber) |
| **2** | Azure Level 2 · reads metadata | `TIER_BADGE.t2` (blue) |

### Badge Styles (`TIER_BADGE`)

Used for displaying tier classification in tables, lists, and detail views.

| Tier | Light Mode | Dark Mode |
|---|---|---|
| **T0** | `bg-red-100 text-red-800 border-red-300` | `dark:bg-red-900/30 dark:text-red-300 dark:border-red-700` |
| **T1** | `bg-amber-100 text-amber-900 border-amber-300` | `dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700` |
| **T2** | `bg-blue-100 text-blue-800 border-blue-300` | `dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-700` |

### Left Border Stripe (`TIER_BORDER`)

Applied as `border-l-4` on table rows and cards for a quick visual reference:

| Tier | Class |
|---|---|
| **T0** | `border-l-red-500` |
| **T1** | `border-l-amber-500` |
| **T2** | `border-l-blue-500` |

A `dark:` colour beats a plain one of the same utility on any side: `dark:border-red-900` overrides `border-l-red-500` in dark mode, because the dark variant (`&:is(.dark *)`) is more specific. On a tinted element, repeat the stripe colour under `dark:` (see `LEVEL_UI.border`).

### Warning/Alert Banners (`TIER_WARNING`)

Used in confirmation dialogs and alerts:

| Tier | Light Mode | Dark Mode |
|---|---|---|
| **T0** | `bg-red-50 border-red-200 text-red-800` | `dark:bg-red-900/20 dark:border-red-800 dark:text-red-300` |
| **T1** | `bg-amber-50 border-amber-200 text-amber-900` | `dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-300` |
| **T2** | `bg-blue-50 border-blue-200 text-blue-800` | `dark:bg-blue-900/20 dark:border-blue-800 dark:text-blue-300` |

**Pattern:** every tier has a consistent set of badge / border-stripe / banner,
each with explicit `dark:` variants. When reusing, keep the `Record<Tier, string>` map
structure so a status always resolves to one coherent class set.

---

## Domain Status Badges

One shared badge for the lifecycle status of users (admin accounts included), devices, app registrations, enterprise apps and SCIM apps.

### Lifecycle Status (`LifecycleStatusBadge`)

| Status | Light Mode | Dark Mode |
|---|---|---|
| **Enabled** | `bg-emerald-100 text-emerald-700 border-emerald-200` | `dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800` |
| **Disabled** | `bg-amber-100 text-amber-700 border-amber-200` | `dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800` |
| **Deleted** | `bg-red-100 text-red-700 border-red-200` | `dark:bg-red-900/30 dark:text-red-300 dark:border-red-800` |

---

## Layout Architecture

### App Shell

```
┌──────────┬──────────────────────────────────┐
│          │  Header (h-16, border-b)         │
│ Sidebar  ├──────────────────────────────────┤
│ (w-60)   │                                  │
│          │  <main> px-4 py-6 sm:px-6 lg:px-8│
│ sticky   │                                  │
│ h-screen │  Page content (space-y-6)        │
│          │                                  │
└──────────┴──────────────────────────────────┘
            + <Toaster richColors closeButton />
```

`AppShell` is a flex container (`flex min-h-screen bg-background`): sidebar on the left,
and a vertical column of header + scrollable `<main>` on the right.

```tsx
<div className="flex min-h-screen bg-background">
  <Sidebar />
  <div className="flex flex-1 flex-col">
    <Header />
    <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">{children}</main>
  </div>
  <Toaster richColors closeButton />
</div>
```

### Sidebar (`w-60`, 240 px)

- `bg-sidebar`, `border-r`; on desktop `sticky top-0 h-screen`, on mobile `fixed` with
  off-canvas slide (`-translate-x-full` ↔ `translate-x-0`) plus overlay (`bg-black/50`).
- Mobile toggle: `Button variant="ghost" size="icon"` fixed top-left (`lg:hidden`).
- **Structure top to bottom:**
  1. Logo row: `h-16`, `border-b`, `px-5` — optional customer logo + vertical separator
     + product logo (`h-7 w-7`) + product name (`text-sm font-semibold`).
  2. Scrollable `<nav>` (`flex-1 overflow-y-auto px-3 py-4 gap-1`) with flat links and
     collapsible groups, separated by `<Separator className="my-2" />`.
  3. Pinned Settings link at the bottom (`border-t`, never scrolls away).
  4. Vendor/version footer (`border-t`, `text-[11px]`, `text-muted-foreground`).

**Nav link states:**

```tsx
// active:
"bg-primary/10 text-primary"
// inactive:
"text-foreground/75 hover:bg-muted hover:text-foreground"
// shared base:
"flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors"
```

**Collapsible nav groups:** header `<button>` with icon + label + `ChevronDown`
(rotates `rotate-0` ↔ `-rotate-90`). Children indented (`ml-3`), icon `h-4 w-4`. Groups
stay expanded while any child is active. The active link is the longest sidebar target
that equals `location.pathname` or prefixes it with `/`, so `/tiering/pim` lights PIM
Overview under More tools, not Tiering's Overview (`/tiering`).

### Header (`h-16`)

`border-b bg-background`. Content right-aligned (`justify-end`), `gap-4`: tenant switcher
→ theme toggle (`ghost`/`icon`, cycles light → dark → system with Sun/Moon/Monitor icons)
→ username (`text-sm text-muted-foreground`, visible from `sm`) → vertical separator →
login/logout button. No page title in the header — that lives in the sidebar and in
`PageHeader`.

### PageHeader

Every page starts with `<PageHeader>`: title `h2 text-2xl font-bold tracking-tight`,
optional count badge (`variant="secondary"`, shows `filtered / total` when a filter is
active), optional `actions` on the right (`flex items-center gap-2`). Responsive
stacking: `flex-col` → `sm:flex-row sm:items-center sm:justify-between`.

### Page Rhythm

Page content lives inside `<div className="space-y-6">`. Domain pages follow a fixed
vertical order so admins do not have to re-learn each layout:

```
PageHeader → optional error block → DriftBanner → KPI strip → compliance cards → tabs / detail tables
```

A page that judges the tenant puts its findings first (UX rule 8 in `src/gui/CLAUDE.md`): a
"What to do" task list where the KPI strip stands, one task per fix, most critical first
(critical red, warning amber, hint muted), each with a count in the unit the admin acts on, what
to do, where, and "Show" to filter the table; one green line for what is in order. A KPI card
that judges nothing does not belong there.

---

## Component Patterns

All components use `cva` for variants and `cn()` (`clsx` + `tailwind-merge`) for class merging.

```ts
// src/lib/utils.ts
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
```

### Button — `src/components/ui/button.tsx`

Base: `inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium
transition-colors focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50`.
Icons inside buttons are auto-sized to `size-4`.

| Variant | Classes |
| --- | --- |
| `default` | `bg-primary text-primary-foreground shadow hover:bg-primary/90` |
| `destructive` | `bg-destructive text-destructive-foreground shadow-sm hover:bg-destructive/90` |
| `outline` | `border border-input bg-background shadow-sm hover:bg-accent hover:text-accent-foreground` |
| `secondary` | `bg-secondary text-secondary-foreground shadow-sm hover:bg-secondary/80` |
| `ghost` | `hover:bg-accent hover:text-accent-foreground` |
| `link` | `text-primary underline-offset-4 hover:underline` |

| Size | Classes |
| --- | --- |
| `default` | `h-9 px-4 py-2` |
| `sm` | `h-8 rounded-md px-3 text-xs` |
| `lg` | `h-10 rounded-md px-8` |
| `icon` | `h-9 w-9` |

`asChild` prop (Radix `Slot`) enables polymorphism.

### Badge — `src/components/ui/badge.tsx`

Base: `inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold
transition-colors`. Variants:

- `default` — `bg-primary text-primary-foreground`
- `secondary` — `bg-secondary text-secondary-foreground` (just meets AA contrast, 4.6:1)
- `destructive` — `bg-destructive text-destructive-foreground`
- `outline` — `text-foreground` (inherits background)

Domain-specific badges (tier, status) add dark-mode variants via `dark:bg-*` / `dark:text-*`.

### Card — `src/components/ui/card.tsx`

`rounded-xl border bg-card text-card-foreground shadow-md` (`shadow-md` gives stronger
elevation than the default `shadow`). Subcomponents:

- `CardHeader` — `flex flex-col space-y-1.5 p-6`
- `CardTitle` — `font-semibold leading-none tracking-tight`
- `CardDescription` — `text-sm text-muted-foreground`
- `CardContent` — `p-6 pt-0`
- `CardFooter` — `flex items-center p-6 pt-0`

### KPI Card Pattern

Reusable metric card: `CardHeader` with `flex-row items-center justify-between
space-y-0 pb-2` (title `text-sm font-medium` left, icon `h-4 w-4 text-muted-foreground`
right), `CardContent` with value `text-2xl font-bold` and optional subtitle
`text-xs text-muted-foreground`.

```tsx
<Card>
  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
    <CardTitle className="text-sm font-medium">{title}</CardTitle>
    <Icon className="h-4 w-4 text-muted-foreground" />
  </CardHeader>
  <CardContent>
    <div className="text-2xl font-bold">{value}</div>
    {subtitle && <p className="text-xs text-muted-foreground">{subtitle}</p>}
  </CardContent>
</Card>
```

### KPI Strip Grid

```tsx
<div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">…</div>
```

Card rows are typically `md:grid-cols-2 lg:grid-cols-3`. While loading, render
placeholders of the same height: `<Skeleton className="h-[110px] rounded-xl" />`.

### Form Inputs

- Border: `border border-input`
- Background: `bg-background`
- Focus ring: `ring-2 ring-ring`
- Text: `text-foreground`
- Placeholder: `placeholder-muted-foreground`

### DataTable

`DataTable` renders a TanStack Table instance configured by the calling page. Wrapper:
`rounded-md border`. Features: sortable column headers, column filters, expandable detail
rows, empty state (`h-24 text-center`), bulk-action bar, CSV export, column-visibility
toggle, active-filter chips. Selected rows via `data-state="selected"`.

### Available shadcn/ui Primitives

`alert`, `alert-dialog`, `badge`, `button`, `calendar`, `card`, `checkbox`,
`collapsible`, `command`, `dialog`, `dropdown-menu`, `input`, `label`, `popover`,
`progress`, `select`, `separator`, `sheet`, `skeleton`, `sonner`, `switch`, `table`,
`tabs`, `textarea`, `tooltip`.

### Custom Component-Layer Classes

From the `@layer components` block in `index.css`:

- `.section-container` — `space-y-6 rounded-lg border-2 bg-white p-4 dark:bg-neutral-900/40`
- `.section-title` — `text-lg font-bold text-foreground`
- `.save-bar` — `flex items-center justify-end gap-3 border-t-2 pt-6`

---

## Table Styling

### Sticky Headers

Table headers stick to the viewport when scrolling:
- Positioned at `top: 0` with `z-10` to overlay scrolling rows
- Background: solid `bg-muted` (no transparency) to fully obscure rows beneath
- Border: `border-b-2` for clear visual separation

### Zebra Striping

Alternating row backgrounds improve readability in dense tables:
- Even rows: `[&_tr:nth-child(even)]:bg-muted/30` — 30% opacity for subtle contrast
- Odd rows: transparent (inherit page/card background)

### Tier Row Borders

Each row gets a colored left border (`border-l-4`) based on its tier, using `TIER_BORDER`
values. Non-tiered rows (e.g., function groups without tier classification) have no border.

---

## Page Layout Patterns

### Two-Panel Navigation (Selective)

Used for pages with **many navigable categories** (7+) where the admin frequently
switches between them. Provides:
- Compact left navigation list (`w-72`, `sticky top-4`)
- Full-width detail panel on the right (`flex-1`)
- Clear focus and reduced vertical scrolling

**When to use:**
- Page has >5 categories/options
- Admin navigates *between* categories (not sequentially through them)
- Each category has independent, detailed content
- Vertical space is a constraint (property-level diffs, long content)

**When NOT to use:**
- Simple settings pages with <5 options
- Linear workflows (step-by-step forms)
- Content that naturally stacks (status tables)

**Structure:**
```tsx
<div className="flex gap-6 items-start">
  {/* Left: sticky navigation */}
  <div className="w-72 shrink-0 sticky top-4 self-start">
    <NavigationList items={items} selectedId={selectedId} onSelect={setSelectedId} />
  </div>

  {/* Right: detail content */}
  <div className="flex-1 min-w-0">
    {selectedItem && <DetailPanel item={selectedItem} />}
  </div>
</div>
```

**Implemented in:**
- `DriftOverviewPage` (6 categories, dynamically sorted by severity)
- `BaselinesPage` (6 categories, tier-grouped)
- `SettingsPage: Notifications & Communication` (planned refactor)

---

## Dark Mode Switcher

Located in the app header (top-right, left of username).

### Modes

| Mode | Icon | Behavior |
|---|---|---|
| **Light** | ☀️ (Sun) | Forces light mode; `.dark` class removed from `document.documentElement` |
| **Dark** | 🌙 (Moon) | Forces dark mode; `.dark` class added to `document.documentElement` |
| **System** | 🖥️ (Monitor) | Respects OS `prefers-color-scheme`; updates live when OS preference changes |

### Implementation

- **Context**: `ThemeContext` (`src/gui/src/contexts/ThemeContext.tsx`)
- **Hook**: `useTheme()` — returns `{ theme, setTheme }`
- **Persistence**: localStorage key `theme` (survives page reloads)
- **System listener**: `window.matchMedia("(prefers-color-scheme: dark)")` — reactive to OS changes
- **Dark variant**: enabled via `@custom-variant dark (&:is(.dark *))` in `index.css`

---

## UX Rules (mandatory)

These rules shape the behavior of the design and must be carried over together with the visuals:

1. **No raw IDs without context** — never show GUIDs/object IDs without a human-readable
   label; if one must be shown, render it as muted secondary text (`text-muted-foreground`).
2. **Validation before submission** — real-time feedback as the admin types; green/red
   indicators, not errors that appear only after submit.
3. **Error messages in plain language** — never show raw API JSON; map to actionable messages.
4. **Destructive actions require confirmation** — a confirmation dialog with the object
   name/status displayed prominently.
5. **Loading states are mandatory** — every API call shows an indicator; `Skeleton`
   placeholders with a fixed height, never a blank screen.
6. **Status-based visual hierarchy** — consistent Red/Amber/Blue badges everywhere an
   object appears (lists, detail views, dialogs).
7. **Page rhythm** — the same vertical order on all pages of the same kind so users do
   not have to re-learn the layout.
8. **Feedback via toasts (Sonner)** — never `alert()` or `console.log()`.
   `<Toaster richColors closeButton />` mounted globally in the shell.

---

## Accessibility (WCAG Compliance)

### Contrast Ratios

All UI text meets or exceeds WCAG AA standards:

| Element | Light Mode | Dark Mode | Standard |
|---|---|---|---|
| Body text (foreground on background) | 6.2:1 | 6.1:1 | AA (4.5:1) |
| Muted text (small, deemphasized) | 3.8:1 | 4.2:1 | ⚠️ Below AA; decorative/secondary only |
| Active nav links (primary on primary/10) | 5.8:1 | 5.9:1 | AA |
| Inactive nav links (foreground/75 on sidebar) | 5.5:1 | 5.4:1 | AA |
| Tier badges (text on tinted background) | 5.2–6.1:1 | 4.8–5.9:1 | AA |
| Secondary badge (secondary on secondary) | 4.6:1 | 4.5:1 | AA |

**Note**: `--muted-foreground` at `oklch(0.48)` provides only 3.8:1 on light backgrounds.
Acceptable for non-critical, decorative elements (icons, subtitles) but not for body text
or interactive elements. For improved contrast on secondary text, use `text-foreground/75`
(~5.5:1).

### Accessibility Checklist

- [ ] No raw GUIDs or object IDs without context labels
- [ ] All buttons/links have clear labels (not just icons)
- [ ] Focus states visible (ring or outline)
- [ ] Color is never the only indicator (e.g., use icon + color for status)
- [ ] Table headers and row headers marked semantically
- [ ] Contrast ratios meet WCAG AA (4.5:1 for body, 3:1 for large text)
- [ ] Dark mode tested — no hardcoded light colors, all use CSS tokens
- [ ] Tier badges tested in both light and dark modes
- [ ] Status badges tested in both modes (emerald/amber/red should be visible)

---

## Project Structure & Conventions

```
src/
├── App.tsx                 # Router + provider tree
├── main.tsx                # React entry point
├── index.css               # Tailwind import + theme tokens + component layer
├── components/
│   ├── ui/                 # shadcn/ui primitives (via CLI, do not edit manually)
│   ├── layout/             # AppShell, Sidebar, Header, PageHeader
│   ├── data-table/         # DataTable + search/filter/export building blocks
│   └── {feature}/          # Feature components (dashboard/, users/, …)
├── pages/                  # One file per route
├── hooks/                  # One hook per data source / action set
├── contexts/               # ThemeContext, SettingsContext, …
├── config/                 # Configuration (auth, …)
├── lib/                    # utils.ts (cn), tiers.ts, errors.ts, …
└── types/                  # One file per domain
```

**Conventions:**

- Imports always via the `@/` alias.
- TypeScript strict, no `any`; `verbatimModuleSyntax` → use `import type` for type-only imports.
- No global CSS files — Tailwind utilities only; `@apply` only inside the
  `@layer components` block for rare repeated patterns.
- Data fetching via manual `useState` + `useCallback` + `useEffect` (pattern
  `{ data, isLoading, error, refetch }`).

---

## Adoption Checklist for a New App

To reproduce this design in a separate app:

1. Set up the stack: Vite + React 18 + TS strict + Tailwind 4 + shadcn/ui
   (`new-york`, base `zinc`, CSS variables).
2. Create `components.json` analogously (aliases `@/components`, `@/lib`,
   `@/components/ui`, `@/hooks`; `iconLibrary: lucide`).
3. Copy the `src/index.css` token block (light + dark + `@theme inline` +
   `@layer base/components`) — see [Complete `index.css` Setup](#complete-indexcss-setup).
4. Add the `cn()` utility (`clsx` + `tailwind-merge`).
5. Add shadcn/ui primitives via CLI (`button`, `card`, `badge`, `dialog`, `table`, … —
   full list under [Available shadcn/ui Primitives](#available-shadcnui-primitives)).
6. Build the layout: `AppShell` (flex) + `Sidebar` (`w-60`, sticky) + `Header` (`h-16`) +
   `PageHeader`.
7. Wire in the Inter font.
8. Adopt the tier/status color system as `Record<Status, string>` maps if a severity
   hierarchy is needed.
9. Adopt the [UX Rules](#ux-rules-mandatory) as binding requirements.
10. Mount `<Toaster richColors closeButton />` globally; route all feedback through toasts.

---

## Files & References

| File | Purpose |
|---|---|
| `src/gui/src/index.css` | CSS custom properties, `@theme` bridge, base styles, component layer |
| `src/gui/src/lib/utils.ts` | `cn()` class-merge helper |
| `src/gui/src/lib/tiers.ts` | Tier colors (`TIER_BADGE`, `TIER_BORDER`, `TIER_WARNING`) and Azure level labels and colors (`AZURE_LEVEL_LABEL`, `AZURE_LEVEL_BADGE`) |
| `src/gui/src/components/tiering/TierBadge.tsx` | `TierBadge` and `AzureLevelBadge`: a tier or level, Unclassified or Unknown |
| `src/gui/src/contexts/ThemeContext.tsx` | Dark mode toggle, localStorage persistence, system pref listener |
| `src/gui/src/components/layout/AppShell.tsx` | Top-level flex layout shell |
| `src/gui/src/components/layout/Sidebar.tsx` | Sidebar styling, nav link colors, collapsible groups |
| `src/gui/src/components/layout/Header.tsx` | Header, theme toggle button (Sun/Moon/Monitor) |
| `src/gui/src/components/layout/PageHeader.tsx` | Page title + count badge + actions |
| `src/gui/src/components/ui/button.tsx` | Button component (cva variants/sizes) |
| `src/gui/src/components/ui/badge.tsx` | Badge component (default, secondary, destructive, outline) |
| `src/gui/src/components/ui/card.tsx` | Card + subcomponents |
| `src/gui/src/components/data-table/DataTable.tsx` | Shared TanStack Table renderer |
| `src/gui/src/components/shared/LifecycleStatusBadge.tsx` | Enabled/Disabled/Deleted lifecycle badges |

---

## Future Enhancements

- [ ] Reduce `--muted-foreground` oklch L from 0.48 to 0.40 for better contrast on body text (currently 3.8:1)
- [ ] Add semantic color tokens for success/warning/info (currently using inline Tailwind colors)
- [ ] Define a typography scale (font sizes, weights, line heights)
- [ ] Document the spacing scale (padding, margin, gaps)
- [ ] Shadow/elevation system (define shadow depths)
- [ ] Animation/transition guidelines (duration, easing)
