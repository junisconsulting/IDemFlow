import { describe, it, expect } from "vitest";
import type { Row } from "@tanstack/react-table";
import { lastSignInFilterFn } from "@/components/users/columns";
import type { CloudUser } from "@/types/cloudUser";

/** A row whose Last Sign-In and Created columns hold these dates. */
function row(lastSignIn: string | null, created: string): Row<CloudUser> {
  const values: Record<string, unknown> = { lastSignIn, createdDateTime: created };
  return { getValue: (id: string) => values[id] } as unknown as Row<CloudUser>;
}

const until = (orCreated?: boolean) => ({ from: null, to: "2026-08-29", includeNever: false, neverOnly: false, orCreated });

describe("lastSignInFilterFn", () => {
  it("judges an account that never signed in by its creation date with orCreated (signin=idle:N)", () => {
    expect(lastSignInFilterFn(row(null, "2026-05-01T00:00:00Z"), "lastSignIn", until(true))).toBe(true);
    expect(lastSignInFilterFn(row(null, "2026-11-01T00:00:00Z"), "lastSignIn", until(true))).toBe(false);
    // A sign-in decides on its own, whatever the creation date
    expect(lastSignInFilterFn(row("2026-11-20T00:00:00Z", "2020-01-01T00:00:00Z"), "lastSignIn", until(true))).toBe(false);
    expect(lastSignInFilterFn(row("2026-05-01T00:00:00Z", "2020-01-01T00:00:00Z"), "lastSignIn", until(true))).toBe(true);
  });

  it("keeps the plain date filter without it", () => {
    expect(lastSignInFilterFn(row(null, "2026-05-01T00:00:00Z"), "lastSignIn", until())).toBe(false);
  });
});
