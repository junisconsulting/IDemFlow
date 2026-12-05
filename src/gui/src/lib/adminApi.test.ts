import { describe, it, expect, vi, afterEach } from "vitest";
import { adminFetch } from "@/lib/adminApi";

// The ID token proves who the admin is; it must never leave this origin.
describe("adminFetch", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("refuses every URL outside this instance's /api/ routes, before any request", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    for (const url of ["https://evil.example/api/config", "//evil.example/api/config", "api/config", "/apix"]) {
      await expect(adminFetch(url)).rejects.toThrow(/only calls this instance's \/api\/ routes/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("passes an /api/ route through to fetch", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    await adminFetch("/api/automations");
    expect(fetchSpy).toHaveBeenCalledWith("/api/automations", expect.any(Object));
  });
});
