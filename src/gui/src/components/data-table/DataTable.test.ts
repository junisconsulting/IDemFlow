import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { expect, it } from "vitest";
import { DataTable } from "@/components/data-table/DataTable";
import { createSelectColumn } from "@/components/data-table/SelectColumn";

type Row = { id: string; displayName: string };

const columns: ColumnDef<Row, unknown>[] = [
  createSelectColumn<Row>((r) => r.displayName),
  { id: "expand", header: () => null, cell: () => null },
  { id: "actions", cell: () => null },
  { accessorKey: "displayName", meta: { displayName: "Display Name" } },
];

/** Renders one row through the shared DataTable, the way every list does. */
function Table() {
  const table = useReactTable({
    data: [{ id: "00000000-guid", displayName: "Jane Doe" }],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (r) => r.id,
    enableRowSelection: true,
  });
  return createElement(DataTable<Row>, { table });
}

it("renders a display column's own header and a titled column's sort header", () => {
  const html = renderToStaticMarkup(createElement(Table));
  // TanStack gives every column a default header function, so a test on the
  // function alone would render "displayName" here and drop sort and filter
  expect(html).toContain("<span>Display Name</span>");
  expect(html).toContain('aria-label="Select all visible rows"');
  expect(html).not.toMatch(/>(Select|expand|actions|__select)</);
  // A row checkbox is named after the row, not its object id
  expect(html).toContain('aria-label="Select Jane Doe"');
  expect(html).not.toContain("00000000-guid");
});
