---
paths:
  - "src/gui/src/**/*.ts"
  - "src/gui/src/**/*.tsx"
---
- A date-range filter day (`DateRangeFilterValue.from` / `to`, the URL filters, the start page's cutoffs) is a LOCAL
  calendar day: build it with `toLocalDay(date)` and read it with `fromLocalDay(day)` (`lib/dateUtils.ts`). Never
  `toISOString().slice(0, 10)` (the UTC day: in Berlin a picked 16 October became the 15th) and never
  `new Date("YYYY-MM-DD")` (UTC midnight: the day before west of UTC). Found 2026-12-03 (B69).
- App Owner Attestation campaign days are UTC days and go through `formatDay` (`AppAttestationCampaignTab.tsx`); `formatDate` / `formatDateTime` take
  full timestamps only.
- A test of day logic builds its moments with `new Date(y, m, d, h)` (local), so it holds in every zone; check with
  `TZ=Pacific/Kiritimati` and `TZ=Pacific/Pago_Pago npx vitest run <file>`.
