import { describe, it, expect } from "vitest";
import { readServerConfig, serverConfigHold } from "@/lib/serverConfig";

/** A Response the way the backend would send it. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("readServerConfig", () => {
  it("never hands out an error body as config, and keeps the gate's sentence", async () => {
    const read = await readServerConfig(async () =>
      json({ error: "No sign-in token was sent — reload the page and sign in again.", gate: true }, 401),
    );
    expect(read).toEqual({ ok: false, message: "No sign-in token was sent — reload the page and sign in again." });
  });

  it("treats a 2xx without a JSON object (the SPA's index.html) as unreadable", async () => {
    const html = await readServerConfig(async () => new Response("<!doctype html>", { status: 200 }));
    expect(html.ok).toBe(false);
    const array = await readServerConfig(async () => json([]));
    expect(array.ok).toBe(false);
  });

  it("turns a network failure into unreadable instead of throwing", async () => {
    const read = await readServerConfig(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(read).toEqual({ ok: false, message: "Failed to fetch" });
  });

  it("hands out a 200 JSON object as the config", async () => {
    const read = await readServerConfig<{ backendAuthMode: string }>(async () => json({ backendAuthMode: "delegated" }));
    expect(read).toEqual({ ok: true, config: { backendAuthMode: "delegated" } });
  });
});

describe("serverConfigHold", () => {
  it("holds while loading and while unreadable, naming the backend's reason", () => {
    expect(serverConfigHold({ status: "loading" })).toMatch(/Reading/);
    expect(serverConfigHold({ status: "unreadable", message: "Backend returned 503" })).toMatch(
      /could not be read.*Backend returned 503$/,
    );
    expect(serverConfigHold({ status: "loaded" })).toBeNull();
  });
});
