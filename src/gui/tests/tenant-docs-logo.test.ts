/**
 * The customer logo of the Tenant Documentation job (tenant-docs-logo.cjs).
 *
 * What is pinned (start page spec 16–19): PNG and JPEG are recognised by
 * their magic bytes and kept byte for byte, an SVG becomes a 160 px high PNG
 * after the illustrations' SVG gate, and every failure (HTTP error, timeout,
 * network error, too large by header or by body, wrong type, refused SVG)
 * keeps the previous logo and returns a warning naming the host but not the
 * path or query; an empty URL means no logo and no warning.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { loadLogo } = createRequire(import.meta.url)("../tenant-docs-logo.cjs");
const { svgToPng } = createRequire(import.meta.url)("../tenant-docs-pictures.cjs");

const URL = "https://cdn.contoso.example/brand/logo?sig=secret";
const PNG: Buffer = svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#1e40af"/></svg>`, { width: 20 });
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const SVG = `﻿  <?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#047857"/></svg>`;
/** PNG with an IHDR claiming 2001 × 2000 px: only the header is read before it is refused. */
const hugePng = Buffer.from(PNG);
hugePng.writeUInt32BE(2001, 16);
hugePng.writeUInt32BE(2000, 20);
const PREVIOUS = { name: "logo.jpg", bytes: Buffer.from([0xff, 0xd8, 0xff, 9]) };

/** A fetch that answers every request with this body and status. */
const answer = (body: BodyInit | null, status = 200, headers: Record<string, string> = {}) => async () => new Response(body, { status, headers });

describe("loadLogo", () => {
  it("keeps a PNG and a JPEG byte for byte", async () => {
    expect(await loadLogo({ url: URL, previous: null, fetchImpl: answer(new Uint8Array(PNG)) })).toEqual({ file: { name: "logo.png", bytes: PNG }, warning: null });
    expect(await loadLogo({ url: URL, previous: PREVIOUS, fetchImpl: answer(new Uint8Array(JPEG)) })).toEqual({ file: { name: "logo.jpg", bytes: JPEG }, warning: null });
  });

  it("converts an SVG (after a BOM, whitespace and an XML declaration) to a 160 px high PNG", async () => {
    const { file, warning } = await loadLogo({ url: URL, previous: null, fetchImpl: answer(SVG) });
    expect(warning).toBeNull();
    expect(file.name).toBe("logo.png");
    expect(file.bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(file.bytes.readUInt32BE(16)).toBe(320); // IHDR width
    expect(file.bytes.readUInt32BE(20)).toBe(160); // IHDR height
  });

  it("accepts an SVG whose root element follows editor comments", async () => {
    const commented = `<?xml version="1.0"?>\n<!-- Created with Inkscape -->\n<!-- second -->\n${SVG.slice(SVG.indexOf("<svg"))}`;
    const { file, warning } = await loadLogo({ url: URL, previous: null, fetchImpl: answer(commented) });
    expect(warning).toBeNull();
    expect(file.bytes.readUInt32BE(20)).toBe(160);
  });

  it("keeps a redirect within HTTPS", async () => {
    const redirected = async () => Object.defineProperties(new Response(new Uint8Array(PNG)), { redirected: { value: true }, url: { value: "https://cdn.example/logo.png" } });
    expect((await loadLogo({ url: URL, previous: null, fetchImpl: redirected })).file).toEqual({ name: "logo.png", bytes: PNG });
  });

  it("an empty URL means no logo and no warning, even with a previous one", async () => {
    for (const url of ["", "   ", undefined]) {
      expect(await loadLogo({ url, previous: PREVIOUS, fetchImpl: () => { throw new Error("no fetch expected"); } })).toEqual({ file: null, warning: null });
    }
  });

  const hangs = (_url: string, { signal }: { signal: AbortSignal }) =>
    new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  const networkError = async () => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }) });
  };

  it.each([
    ["a 404", { fetchImpl: answer("not found", 404) }, "the server answered 404"],
    ["a timeout", { fetchImpl: hangs, timeoutMs: 20 }, "no answer within 0.02 seconds"],
    ["a network error", { fetchImpl: networkError }, "the request failed (ENOTFOUND)"],
    ["a declared size over the limit", { fetchImpl: answer(new Uint8Array(PNG), 200, { "content-length": "2000000" }) }, "larger than 1024 KB"],
    ["a body over the limit", { fetchImpl: answer(new Uint8Array(Buffer.concat([PNG, Buffer.alloc(200)]))), maxBytes: 100 }, "larger than 0 KB"],
    ["a GIF", { fetchImpl: answer("GIF89a....") }, "not a PNG, JPEG or SVG image"],
    ["HTML", { fetchImpl: answer("<html><svg></svg></html>") }, "not a PNG, JPEG or SVG image"],
    ["a PNG with too many pixels", { fetchImpl: answer(new Uint8Array(hugePng)) }, "more than 4 million pixels"],
    ["a redirect to plain HTTP", { fetchImpl: async () => Object.defineProperties(new Response(new Uint8Array(PNG)), { redirected: { value: true }, url: { value: "http://intranet.example/logo.png" } }) }, "redirected to an address without HTTPS"],
    ["an SVG reaching outside itself", { fetchImpl: answer(`<svg xmlns="http://www.w3.org/2000/svg"><image href="/etc/passwd"/></svg>`) }, "the SVG was refused because it references something outside the picture"],
  ])("%s keeps the previous logo and warns", async (_name, options, reason) => {
    for (const previous of [PREVIOUS, null]) {
      const { file, warning } = await loadLogo({ url: URL, previous, ...options });
      expect(file).toBe(previous);
      expect(warning).toContain("cdn.contoso.example");
      expect(warning).toContain(reason);
      expect(warning).toContain(previous ? "the logo committed earlier stays" : "the pages show no logo");
      expect(warning).not.toContain("secret");
      expect(warning).not.toContain("/brand");
    }
  });

  it("a rasterizer that throws keeps the previous logo", async () => {
    const { file, warning } = await loadLogo({ url: URL, previous: PREVIOUS, fetchImpl: answer(SVG), rasterize: () => { throw new Error("boom"); } });
    expect(file).toBe(PREVIOUS);
    expect(warning).toContain("the SVG could not be converted to PNG");
  });
});
