---
paths:
  - "src/gui/src/components/**/*olumns.tsx"
  - "src/gui/src/components/data-table/**"
  - "src/gui/src/pages/**"
---
- `DataTable` gives a column with a title (`meta.displayName`, else a string `header`) the sort and filter header; a
  column without one renders its `header` function: the select checkbox, or nothing for an expand or actions column,
  which needs neither `header` nor `displayName`. TanStack gives every column a default header function that returns
  the accessor key, so a data column without a title shows its bare key, unsortable and unfilterable
  (`DataTable.test.ts`). An actions column sets `enableHiding: false`. Found 2026-12-03.
- `createSelectColumn(getLabel)` names each row checkbox after `getLabel(row)`, never the row id (an object id).
