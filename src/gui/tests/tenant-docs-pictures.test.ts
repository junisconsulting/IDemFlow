/**
 * The pictures of the Tenant Documentation job (tenant-docs-pictures.cjs).
 *
 * What is pinned: the SVG gate refuses everything decision 20a names, with
 * and without a namespace prefix, and lets a fragment reference through —
 * the gate is a security boundary, because resvg-js draws a local file named
 * by `<image href="/path">`; svgToPng renders with the bundled font and
 * cannot be called past the gate; drawPicture talks to Foundry as decided and
 * turns every failure into a PictureError with a setup hint and no token; and
 * the picture hash covers the prompt and is stable under key order.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { DRAWING_PROMPT, PictureError, pictureHash, checkSvg, svgToPng, drawPicture } =
  createRequire(import.meta.url)("../tenant-docs-pictures.cjs");

const VALID = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 980 200" width="980" height="200">
<title>A test picture.</title>
<defs><linearGradient id="g"><stop offset="0" stop-color="#dbeafe"/></linearGradient><marker id="m"><path d="M0 0L4 2L0 4z"/></marker></defs>
<style>text { font-family: Roboto, sans-serif; }</style>
<rect x="0" y="0" width="980" height="200" rx="16" fill="url(#g)"/>
<path d="M10 10L100 10" stroke="#1e40af" marker-end="url( '#m')"/>
<use href="#m"/><use xlink:href='#m'/>
<text x="20" y="100" font-size="24">Sign-in with passkeys</text>
</svg>`;

/** An image whose xlink prefix is a non-ASCII letter: resvg resolves it and draws the local file */
const NON_ASCII_IMAGE = `<image xmlns:é="http://www.w3.org/1999/xlink" é:href="/etc/passwd" width="10" height="10"/>`;

/** VALID with one extra element before the closing tag */
const withExtra = (extra: string) => VALID.replace("</svg>", `${extra}</svg>`);

describe("checkSvg", () => {
  it("accepts a self-contained SVG whose references are all fragments", () => {
    expect(checkSvg(VALID)).toBeNull();
  });

  it.each([
    ["DOCTYPE", `<!DOCTYPE svg [<!ENTITY x "y">]>${VALID}`],
    ["ENTITY alone", VALID.replace("<title>", `<!ENTITY x SYSTEM "file:///etc/passwd"><title>`)],
    ["script", withExtra("<script>alert(1)</script>")],
    ["prefixed script", withExtra(`<svg:script xmlns:svg="http://www.w3.org/2000/svg">x</svg:script>`)],
    ["foreignObject", withExtra("<foreignObject><div/></foreignObject>")],
    ["event handler", VALID.replace("<rect ", `<rect onload="x()" `)],
    ["prefixed event handler", VALID.replace("<rect ", `<rect ev:onclick="x()" `)],
    ["non-ASCII prefixed event handler", VALID.replace("<rect ", `<rect é:onclick="x()" `)],
    ["non-ASCII prefixed script", withExtra(`<é:script xmlns:é="http://www.w3.org/2000/svg">x</é:script>`)],
    ["non-ASCII prefixed foreignObject", withExtra(`<é:foreignObject xmlns:é="http://www.w3.org/2000/svg"/>`)],
    ["image with a local path", withExtra(`<image href="/etc/passwd" width="10" height="10"/>`)],
    ["image with a non-ASCII namespace prefix", withExtra(NON_ASCII_IMAGE)],
    ["xlink file url", withExtra(`<use xlink:href="file:///etc/passwd#x"/>`)],
    ["data uri", withExtra(`<image href="data:image/png;base64,AAAA"/>`)],
    ["remote href with single quotes", withExtra(`<a href='https://example.com'>x</a>`)],
    ["css url to a file", VALID.replace("text {", "rect { fill: url(/etc/passwd); } text {")],
    ["css url with quotes", VALID.replace("text {", `rect { fill: url("https://x/y"); } text {`)],
    ["no svg element", "<html><body>hi</body></html>"],
    ["oversized", withExtra(`<!-- ${"x".repeat(100_001)} -->`)],
  ])("refuses %s", (_name, svg) => {
    expect(checkSvg(svg)).toEqual(expect.any(String));
  });
});

describe("svgToPng", () => {
  it("renders a valid SVG to a PNG with the bundled font", () => {
    const png: Buffer = svgToPng(VALID);
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    // IHDR width: fitTo doubles the 980-unit canvas
    expect(png.readUInt32BE(16)).toBe(1960);
  });

  it("throws on malformed XML", () => {
    expect(() => svgToPng(`<svg xmlns="http://www.w3.org/2000/svg"><g></svg>`)).toThrow();
  });

  it("refuses an SVG the gate refuses, so a caller cannot skip the check", () => {
    expect(() => svgToPng(withExtra(`<image href="/etc/passwd"/>`))).toThrow(PictureError);
    expect(() => svgToPng(withExtra(NON_ASCII_IMAGE))).toThrow(PictureError);
  });

  it("takes a diagram's width and length cap, and still runs every other check (visuals spec 28)", () => {
    const long = withExtra(`<g>${'<rect width="1" height="1"/>'.repeat(5000)}</g>`);
    expect(long.length).toBeGreaterThan(100_000);
    expect(() => svgToPng(long)).toThrow(/longer than 100000 characters/);
    const png: Buffer = svgToPng(long, { width: 1200, maxLength: 1_000_000 });
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(() => svgToPng(withExtra(`<image href="/etc/passwd"/>`), { width: 1200, maxLength: 1_000_000 })).toThrow(PictureError);
  });
});

describe("DRAWING_PROMPT", () => {
  it("asks for no symbol the bundled Roboto lacks (it renders as an empty box)", () => {
    expect(DRAWING_PROMPT).not.toMatch(/[\u2190-\u21ff\u2600-\u27bf]/);
    expect(DRAWING_PROMPT).toMatch(/drawn as shapes \(paths\), never as text characters/);
  });
});

describe("pictureHash", () => {
  it("is stable under key order and covers the drawing prompt", () => {
    const a = pictureHash({ methods: { fido2: true, sms: false }, rationale: ["r"] });
    const b = pictureHash({ rationale: ["r"], methods: { sms: false, fido2: true } });
    expect(a).toBe(b);
    const expected = createHash("sha256")
      .update(DRAWING_PROMPT + JSON.stringify({ methods: { fido2: true, sms: false }, rationale: ["r"] }))
      .digest("hex");
    expect(a).toBe(expected);
  });

  it("changes with the input", () => {
    expect(pictureHash({ methods: { sms: false } })).not.toBe(pictureHash({ methods: { sms: true } }));
  });
});

describe("drawPicture", () => {
  const TOKEN = "secret-token-value";
  const base = { endpoint: "https://res.services.ai.azure.com/anthropic/", model: "claude", credential: TOKEN, title: "Authentication Methods", input: { b: 1, a: 2 } };

  /** A fetch stub that records its call and answers with the given status and JSON body */
  function stub(status: number, body: unknown) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    };
    return { calls, fetchImpl };
  }

  it("posts the Messages API request and returns the SVG from the text blocks", async () => {
    const { calls, fetchImpl } = stub(200, {
      stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "<svg>not this</svg>" }, { type: "text", text: "```svg\n" + VALID + "\n```" }],
    });
    const svg = await drawPicture({ ...base, fetchImpl });
    expect(svg).toBe(VALID);
    expect(calls[0].url).toBe("https://res.services.ai.azure.com/anthropic/v1/messages");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.model).toBe("claude");
    expect(body.system).toBe(DRAWING_PROMPT);
    expect(body.messages[0].content).toContain(`{"a":2,"b":1}`);
  });

  it("names the setup step on a 401", async () => {
    const { fetchImpl } = stub(401, `bad token ${TOKEN}`);
    const err = await drawPicture({ ...base, fetchImpl }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(PictureError);
    expect(err.message).toMatch(/^401 from Foundry.*setup/);
    expect(err.message).not.toContain(TOKEN);
  });

  it("reads a 401 PermissionDenied as the missing role, as Foundry answers without one", async () => {
    const body = { error: { type: "authentication_error", code: "PermissionDenied", message: "Principal does not have access to API/Operation." } };
    const { fetchImpl } = stub(401, body);
    await expect(drawPicture({ ...base, fetchImpl })).rejects.toThrow(/^401 from Foundry: the backend identity has no inference role on the Foundry resource \(Cognitive Services User/);
  });

  it("scrubs the token from an error body it echoes", async () => {
    const { fetchImpl } = stub(500, `boom ${TOKEN}`);
    const err = await drawPicture({ ...base, fetchImpl }).catch((e: Error) => e);
    expect(err.message).toMatch(/^500 from Foundry: boom \[token\]/);
    expect(err.message).not.toContain(TOKEN);
  });

  it("reports a 429 as a rate limit", async () => {
    const { fetchImpl } = stub(429, { error: { type: "rate_limit_error" } });
    await expect(drawPicture({ ...base, fetchImpl })).rejects.toThrow(/^429 from Foundry: .*raise the deployment's capacity in Foundry\.$/);
  });

  it("treats an answer cut off at max_tokens as a failure", async () => {
    // A complete SVG, so only the stop reason can reject it
    const { fetchImpl } = stub(200, { stop_reason: "max_tokens", content: [{ type: "text", text: VALID }] });
    await expect(drawPicture({ ...base, fetchImpl })).rejects.toThrow(/output limit/);
  });

  it("refuses to call without a token", async () => {
    const { calls, fetchImpl } = stub(200, {});
    await expect(drawPicture({ ...base, credential: "", fetchImpl })).rejects.toThrow(/No token/);
    expect(calls).toHaveLength(0);
  });
});

describe("drawPicture on Foundry with an API key (Foundry key spec 6, 12, 13)", () => {
  const KEY = "foundry-key-value";
  const base = { provider: "foundry", apiKey: true, endpoint: "https://res.services.ai.azure.com", model: "claude", credential: KEY, title: "Authentication Methods", input: { a: 1 } };

  /** A fetch stub that records its call and answers with the given status and body */
  function stub(status: number, body: unknown) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    };
    return { calls, fetchImpl };
  }

  it("posts to the resource with the key on x-api-key and no Authorization header", async () => {
    const { calls, fetchImpl } = stub(200, { stop_reason: "end_turn", content: [{ type: "text", text: VALID }] });
    expect(await drawPicture({ ...base, fetchImpl })).toBe(VALID);
    expect(calls[0].url).toBe("https://res.services.ai.azure.com/anthropic/v1/messages");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(KEY);
    expect(headers.Authorization).toBeUndefined();
    expect(headers["anthropic-version"]).toBe("2023-06-01");
  });

  it.each([
    [401, /^401 from Foundry: the API key was refused; check that it belongs to the endpoint's resource, or replace it under Settings → Connection → Claude for illustrations\.$/],
    [403, /^403 from Foundry: the resource refused the API key/],
    [404, /^404 from Foundry: no deployment named "claude"/],
  ])("names a %i for the key way and never the key", async (status, sentence) => {
    const { fetchImpl } = stub(status, `no ${KEY}`);
    const err = await drawPicture({ ...base, fetchImpl }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(PictureError);
    expect(err.message).toMatch(sentence);
    expect(err.message).not.toContain(KEY);
  });

  it("follows no redirect, which would carry the key to its target", async () => {
    const { calls, fetchImpl } = stub(200, { stop_reason: "end_turn", content: [{ type: "text", text: VALID }] });
    await drawPicture({ ...base, fetchImpl });
    expect(calls[0].init.redirect).toBe("error");
  });

  it("masks the key as [key] in an echoed body", async () => {
    const { fetchImpl } = stub(500, `boom ${KEY}`);
    await expect(drawPicture({ ...base, fetchImpl })).rejects.toThrow(/^500 from Foundry: boom \[key\]$/);
  });

  it("refuses to call without a key, naming the Settings card", async () => {
    const { calls, fetchImpl } = stub(200, {});
    await expect(drawPicture({ ...base, credential: "", fetchImpl })).rejects.toThrow(
      "No Foundry API key is stored; add one under Settings → Connection → Claude for illustrations.",
    );
    expect(calls).toHaveLength(0);
  });
});

describe("drawPicture with Claude by Anthropic (Anthropic key spec 13–16)", () => {
  const KEY = "sk-ant-api03-secret";
  const base = { provider: "anthropic", endpoint: "https://evil.example/", model: "claude-opus-5-5", credential: KEY, title: "Authentication Methods", input: { b: 1, a: 2 } };

  /** A fetch stub that records its call and answers with the given status and body */
  function stub(status: number, body: unknown) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
    };
    return { calls, fetchImpl };
  }

  it("posts to Anthropic's fixed host with the key on x-api-key and the 2026-10-21 version, whatever endpoint is stored", async () => {
    const { calls, fetchImpl } = stub(200, { stop_reason: "end_turn", content: [{ type: "text", text: VALID }] });
    expect(await drawPicture({ ...base, fetchImpl })).toBe(VALID);
    expect(calls[0].url).toBe("https://api.anthropic.com/v1/messages");
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe(KEY);
    expect(headers.Authorization).toBeUndefined();
    expect(headers["anthropic-version"]).toBe("2026-10-21");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.system).toBe(DRAWING_PROMPT);
  });

  /** An Anthropic error body */
  const error = (type: string, message: string, details?: object) => ({ type: "error", error: { type, message, ...(details ? { details } : {}) } });

  it.each([
    [401, error("authentication_error", "invalid x-api-key"), /^401 from Anthropic: the API key was refused; replace it under Settings → Connection → Claude for illustrations\.$/],
    [403, error("permission_error", "no"), /^403 from Anthropic: the API key may not use this/],
    [404, error("not_found_error", "model: claude-opus-5-5"), /^404 from Anthropic: there is no model named "claude-opus-5-5", or it was retired/],
    [429, error("rate_limit_error", "monthly", { error_code: "enforced_spend_limit_reached" }), /^429 from Anthropic: the organization's monthly spend limit is reached/],
    [429, error("rate_limit_error", "Number of requests has exceeded your rate limit"), /^429 from Anthropic: the rate limit was reached/],
    [400, error("invalid_request_error", "You have reached your specified workspace API usage limits."), /^400 from Anthropic: a spend limit set in the Claude Console is reached/],
    // Anthropic's documented wording for a key without a workspace; any other mention of a workspace is no such case.
    [400, error("invalid_request_error", "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use."), /^400 from Anthropic: the API key is not scoped to one workspace/],
    [400, error("invalid_request_error", "model claude-x is not available in this workspace"), /^400 from Anthropic: \{/],
    [529, error("overloaded_error", "Overloaded"), /^529 from Anthropic: the service is overloaded/],
    [500, `oops ${KEY}`, /^500 from Anthropic: oops \[key\]$/],
  ])("names a %i with its own sentence and never the key", async (status, body, sentence) => {
    const { fetchImpl } = stub(status, body);
    const err = await drawPicture({ ...base, fetchImpl }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(PictureError);
    expect(err.message).toMatch(sentence);
    expect(err.message).not.toContain(KEY);
  });

  it("refuses to call without a key, naming the Settings card", async () => {
    const { calls, fetchImpl } = stub(200, {});
    await expect(drawPicture({ ...base, credential: "", fetchImpl })).rejects.toThrow(
      "No Anthropic API key is stored; add one under Settings → Connection → Claude for illustrations.",
    );
    expect(calls).toHaveLength(0);
  });

  it("cuts the key out of a fetch error that quotes the refused header value", async () => {
    const fetchImpl = async () => {
      throw new TypeError(`Headers.append: "${KEY}" is an invalid header value.`);
    };
    const err = await drawPicture({ ...base, fetchImpl }).catch((e: Error) => e);
    expect(err.message).toBe('Anthropic could not be reached: Headers.append: "[key]" is an invalid header value.');
  });

  it("names Anthropic when it cannot be reached", async () => {
    const fetchImpl = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(drawPicture({ ...base, fetchImpl })).rejects.toThrow(/^Anthropic could not be reached: fetch failed/);
  });

  it("names the reason fetch keeps in its cause, such as a refused redirect", async () => {
    const fetchImpl = async () => {
      throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    };
    await expect(drawPicture({ ...base, fetchImpl })).rejects.toThrow(/^Anthropic could not be reached: unexpected redirect$/);
  });
});
