/**
 * Tenant Documentation — the customer logo (start page spec 16–20).
 *
 * Fetches the `customerLogoUrl` setting in every run: a PNG or JPEG is kept
 * byte for byte, an SVG is checked like the illustrations and turned into a
 * 160 px high PNG, anything else is refused. A failure keeps the logo the
 * folder already holds and returns a warning for the run; it never throws.
 * No I/O happens at require time.
 */
"use strict";

/** Height in px of a logo converted from SVG (decision 17). */
const LOGO_HEIGHT = 160;

/** Widest PNG made from an SVG logo, so an extreme aspect ratio cannot allocate a huge pixmap. */
const MAX_LOGO_WIDTH = 1600;

/** Longest SVG logo text accepted by the SVG gate: the download limit already bounds it. */
const MAX_SVG_LENGTH = 1_048_576;

/** Most pixels of a PNG logo: jsPDF decodes it synchronously, and a print-size image under 1 MB would block the backend for seconds. */
const MAX_PNG_PIXELS = 4_000_000;

/** Why a logo was refused; its message ends the run's warning sentence. */
class LogoError extends Error {}

/**
 * Turn an SVG logo into a PNG LOGO_HEIGHT px high with the illustrations'
 * resvg pipeline. checkSvg runs before resvg first parses the text, because
 * resvg would draw a local file an `<image href>` names (same gate as the
 * illustrations).
 */
function svgLogoToPng(svg) {
  const pictures = require("./tenant-docs-pictures.cjs");
  const refused = pictures.checkSvg(svg, MAX_SVG_LENGTH);
  if (refused) throw new LogoError(`the SVG was refused because ${refused}`);
  const { Resvg } = require("@resvg/resvg-js");
  const { width, height } = new Resvg(svg, { font: { loadSystemFonts: false } });
  return pictures.svgToPng(svg, { width: Math.min(MAX_LOGO_WIDTH, Math.round((LOGO_HEIGHT * width) / height)), maxLength: MAX_SVG_LENGTH });
}

/** The body as text without a byte-order mark or leading blanks, which an XML declaration may not follow. */
function svgText(bytes) {
  return bytes.toString("utf8").trimStart(); // trimStart removes U+FEFF too
}

/** "png", "jpg" or "svg" by the content itself (magic bytes, SVG text), else null; the Content-Type header is not trusted. */
function logoKind(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  // An XML declaration and comments (editors write "Created with …") may come before the root element.
  return /^(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/.test(svgText(bytes)) ? "svg" : null;
}

/** The response body, refused as soon as it passes maxBytes (declared or read). */
async function readLimited(res, maxBytes) {
  const tooLarge = () => new LogoError(`the file is larger than ${Math.round(maxBytes / 1024)} KB`);
  if (Number(res.headers.get("content-length")) > maxBytes) throw tooLarge();
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Fetch the customer logo (decisions 17–19). Returns { file, warning }:
 * `file` is { name: "logo.png" | "logo.jpg", bytes } or null for no logo,
 * `warning` a run-history sentence or null. An empty URL means no logo and
 * no warning; any failure returns `previous` (the logo the folder holds, or
 * null) with a warning naming the host and the reason. Never throws.
 */
async function loadLogo({ url, previous, fetchImpl = fetch, timeoutMs = 10_000, maxBytes = 1_048_576, rasterize = svgLogoToPng }) {
  if (typeof url !== "string" || !url.trim()) return { file: null, warning: null };
  let host = "the configured address";
  try {
    host = new URL(url.trim()).host;
  } catch {
    // An unparsable URL fails in fetch below; the warning then names no host.
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res;
    try {
      res = await fetchImpl(url.trim(), { signal: controller.signal });
    } catch (err) {
      if (controller.signal.aborted) throw new LogoError(`no answer within ${timeoutMs / 1000} seconds`);
      // Only the error code: a message may quote the full URL, query string included.
      const code = err && err.cause && typeof err.cause.code === "string" ? ` (${err.cause.code})` : "";
      throw new LogoError(`the request failed${code}`);
    }
    // The setting must be https (Settings); a redirect may not leave it.
    if (res.redirected && !/^https:\/\//i.test(res.url)) throw new LogoError("it was redirected to an address without HTTPS");
    if (!res.ok) throw new LogoError(`the server answered ${res.status}`);
    let bytes;
    try {
      bytes = await readLimited(res, maxBytes);
    } catch (err) {
      if (err instanceof LogoError) throw err;
      throw new LogoError(controller.signal.aborted ? `no answer within ${timeoutMs / 1000} seconds` : "the download broke off");
    }
    const kind = logoKind(bytes);
    if (!kind) throw new LogoError("the file is not a PNG, JPEG or SVG image");
    // IHDR width and height, right after the 8-byte signature and the chunk header.
    if (kind === "png" && bytes.length >= 24 && bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > MAX_PNG_PIXELS) {
      throw new LogoError(`the PNG has more than ${MAX_PNG_PIXELS / 1_000_000} million pixels`);
    }
    if (kind !== "svg") return { file: { name: `logo.${kind}`, bytes }, warning: null };
    try {
      return { file: { name: "logo.png", bytes: await rasterize(svgText(bytes)) }, warning: null };
    } catch (err) {
      throw err instanceof LogoError ? err : new LogoError("the SVG could not be converted to PNG");
    }
  } catch (err) {
    const reason = err instanceof LogoError ? err.message : "an unexpected error occurred";
    const kept = previous ? "the logo committed earlier stays" : "the pages show no logo";
    return { file: previous ?? null, warning: `The customer logo could not be loaded from ${host}: ${reason}; ${kept}.` };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { loadLogo };
