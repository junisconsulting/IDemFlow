/**
 * The customer logo the admin uploads (spec .scratch/customer-logo-upload, ADR 0030).
 *
 * One file `customer-logo` in DATA_DIR holds a PNG or a JPEG; its format and
 * pixel size are read from the file's header on every access, nothing is
 * stored beside it. SVG is refused: mail clients show none, and converting it
 * on the request path proved able to hang the backend (ADR 0030). Mails carry
 * the logo as an inline attachment referenced by `cid:customer-logo`, fitted
 * into the mail's 180 × 40 px box. No I/O happens at require time.
 */
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

/** Name of the stored file in DATA_DIR, without an extension: the header tells the format. */
const LOGO_FILE_NAME = "customer-logo";

/** Largest upload: 256 KB (decision 22). */
const MAX_LOGO_BYTES = 262_144;

/** Most pixels of a logo: jsPDF decodes it synchronously for the Tenant Documentation PDF. */
const MAX_LOGO_PIXELS = 4_000_000;

/** The box the mail shows the logo in; one scale for both sides, so it is never squashed (decision 24). */
const MAIL_LOGO_HEIGHT_PX = 40;
const MAIL_LOGO_MAX_WIDTH_PX = 180;

/** Content-ID of the inline mail attachment; the templates reference it as `cid:customer-logo`. */
const LOGO_CONTENT_ID = "customer-logo";

/** Every `<img>` that shows the inline logo, whatever its other attributes. */
const LOGO_IMG = new RegExp(`<img\\b[^>]*\\bsrc\\s*=\\s*["']cid:${LOGO_CONTENT_ID}["'][^>]*>`, "gi");

/** Why an upload was refused; the message is one plain sentence shown to the admin. */
class LogoRefusal extends Error {}

/** "png" or "jpg" by the magic bytes, else null; the Content-Type header is not trusted. */
function logoKind(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return null;
}

/** Width and height from a PNG's IHDR chunk, which follows the 8-byte signature; null when it is not there. */
function pngSize(bytes) {
  if (bytes.length < 24 || bytes.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * Width and height from a JPEG's start-of-frame segment, found by walking the
 * marker segments after SOI; null when the scan starts (or the file ends) first.
 */
function jpegSize(bytes) {
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte before a marker
      continue;
    }
    // Markers without a length: TEM and the restart markers.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end of image or start of scan before any frame
    // SOF0–SOF15, except DHT (C4), JPG (C8) and DAC (CC), which share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > bytes.length) return null;
      return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) };
    }
    const length = bytes.readUInt16BE(i + 2);
    if (length < 2) return null;
    i += 2 + length;
  }
  return null;
}

/**
 * Format and pixel size of a PNG or JPEG from its header, or null when the
 * bytes are neither or their size cannot be read.
 */
function logoInfo(bytes) {
  const kind = logoKind(bytes);
  if (!kind) return null;
  const size = kind === "png" ? pngSize(bytes) : jpegSize(bytes);
  if (!size || !(size.width > 0) || !(size.height > 0)) return null;
  return { kind, contentType: kind === "png" ? "image/png" : "image/jpeg", width: size.width, height: size.height };
}

/** Short hash of the logo bytes; the browser loads `/api/branding/logo?v=<hash>` so the route can be cached long. */
function logoHash(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 12);
}

/**
 * Refuse a PNG whose image data unpacks to more than its header size allows
 * (decision 36): a tiny header over megabytes of packed zeros passes the
 * pixel cap but costs hundreds of MB when the Tenant Documentation PDF
 * decodes it. The bound covers 16-bit RGBA, one filter byte per row and the
 * extra rows of Adam7 interlacing.
 */
function checkPngData(bytes, { width, height }) {
  const idat = [];
  let i = 8;
  while (i + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(i);
    const type = bytes.toString("latin1", i + 4, i + 8);
    if (type === "IDAT") idat.push(bytes.subarray(i + 8, i + 8 + length));
    if (type === "IEND") break;
    i += 12 + length;
  }
  try {
    zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: width * height * 8 + 4 * height + 16 });
  } catch (err) {
    if (err instanceof RangeError) throw new LogoRefusal("The image data is larger than its size allows.");
    throw new LogoRefusal("The image data could not be read.");
  }
}

/**
 * Check an uploaded file (decisions 4–6, 22, 36): a PNG or JPEG of at most
 * 256 KB and 4 megapixels is returned as it came. Throws LogoRefusal with
 * the reason for the admin; the size is checked first.
 */
function prepareLogoUpload(upload) {
  if (upload.length === 0) throw new LogoRefusal("The file is empty.");
  if (upload.length > MAX_LOGO_BYTES) throw new LogoRefusal("The file is larger than 256 KB.");
  if (!logoKind(upload)) throw new LogoRefusal("Only PNG or JPEG files can be used as the logo. Save an SVG logo as PNG first.");
  const info = logoInfo(upload);
  if (!info) throw new LogoRefusal("The image size could not be read.");
  if (info.width * info.height > MAX_LOGO_PIXELS) throw new LogoRefusal("The image is larger than 4 megapixels.");
  if (info.kind === "png") checkPngData(upload, info);
  return { bytes: upload, kind: info.kind };
}

/**
 * The stored logo (decision 26): "absent" when there is no file, "unreadable"
 * with a reason when it cannot be read or is no readable PNG or JPEG, else
 * "ok" with its bytes and header facts.
 */
function readStoredLogo(dataDir) {
  let bytes;
  try {
    bytes = fs.readFileSync(path.join(dataDir, LOGO_FILE_NAME));
  } catch (err) {
    if (err && err.code === "ENOENT") return { status: "absent" };
    return { status: "unreadable", reason: `the file could not be read (${(err && err.code) || "unknown error"})` };
  }
  const info = logoInfo(bytes);
  if (!info) return { status: "unreadable", reason: "the file is not a readable PNG or JPEG image" };
  return { status: "ok", bytes, ...info };
}

/** Store the logo atomically: a reader sees the old file or the new one, never half of it. */
function writeStoredLogo(dataDir, bytes) {
  const file = path.join(dataDir, LOGO_FILE_NAME);
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** Remove the stored logo; no logo stored counts as done (decision 21). */
function removeStoredLogo(dataDir) {
  fs.rmSync(path.join(dataDir, LOGO_FILE_NAME), { force: true });
}

/** The logo's size in the mail: its natural size fitted into the 180 × 40 box, at least 1 px a side. */
function mailLogoSize(width, height) {
  const scale = Math.min(MAIL_LOGO_HEIGHT_PX / height, MAIL_LOGO_MAX_WIDTH_PX / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The Graph sendMail `message` for one mail (decisions 13–15, 25, 37): only a
 * body referencing `cid:customer-logo` gets the inline attachment, and its
 * `<img>` size is set from the same read, so a logo replaced during a run is
 * never squashed. When the stored logo is not "ok", the `<img>` is removed
 * instead, so the mail shows no broken image.
 */
function buildMailMessage({ to, subject, body }, stored) {
  const message = {
    subject,
    body: { contentType: "HTML", content: body },
    toRecipients: (Array.isArray(to) ? to : [to]).map((address) => ({ emailAddress: { address } })),
  };
  if (!body.includes(`cid:${LOGO_CONTENT_ID}`)) return message;
  if (!stored || stored.status !== "ok") {
    message.body.content = body.replace(LOGO_IMG, "");
    return message;
  }
  const size = mailLogoSize(stored.width, stored.height);
  message.body.content = body.replace(LOGO_IMG, (img) =>
    img.replace(/\bwidth\s*=\s*"\d*"/i, `width="${size.width}"`).replace(/\bheight\s*=\s*"\d*"/i, `height="${size.height}"`),
  );
  message.attachments = [
    {
      "@odata.type": "#microsoft.graph.fileAttachment",
      name: `logo.${stored.kind}`,
      contentType: stored.contentType,
      contentBytes: stored.bytes.toString("base64"),
      isInline: true,
      contentId: LOGO_CONTENT_ID,
    },
  ];
  return message;
}

module.exports = {
  LOGO_FILE_NAME,
  MAIL_LOGO_HEIGHT_PX,
  MAIL_LOGO_MAX_WIDTH_PX,
  LogoRefusal,
  prepareLogoUpload,
  logoInfo,
  logoHash,
  readStoredLogo,
  writeStoredLogo,
  removeStoredLogo,
  mailLogoSize,
  buildMailMessage,
};
