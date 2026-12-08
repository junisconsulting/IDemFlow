/**
 * The uploaded customer logo (customer-logo.cjs, spec .scratch/customer-logo-upload).
 *
 * What is pinned: PNG and JPEG are recognised by their magic bytes and their
 * pixel size is read from the header (PNG IHDR, JPEG SOF0 and SOF2 after other
 * segments); every refusal sentence of decisions 4–6, 22 and 36, with the
 * 262,144-byte and 4-megapixel boundaries, SVG refused and a PNG whose data
 * unpacks past its header size refused; the stored file reads as absent,
 * unreadable or ok; writing and removing it (removal idempotent); and the
 * Graph message: the inline attachment with the <img> sized from the same
 * read, or the logo <img> removed when no logo can be read.
 */
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const logo = require("../customer-logo.cjs");
const { svgToPng } = require("../tenant-docs-pictures.cjs");

/** A real 20 × 10 PNG */
const PNG: Buffer = svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="#1e40af"/></svg>`, { width: 20 });

/** The PNG with its IHDR claiming another size: only the header is read. */
function pngClaiming(width: number, height: number) {
  const bytes = Buffer.from(PNG);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** A JPEG header: SOI, an APP0 and a DHT segment, a fill byte, then the given start-of-frame marker with the size. */
function jpeg(sofMarker: number, width: number, height: number) {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const dht = [0xff, 0xc4, 0x00, 0x04, 0x00, 0x00];
  const sof = [0xff, 0xff, sofMarker, 0x00, 0x0b, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x01, 0x01, 0x11, 0x00];
  return Buffer.from([0xff, 0xd8, ...app0, ...dht, ...sof, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
}

const SVG = `<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#047857"/></svg>`;

/** A PNG of the given header size whose IDAT holds `raw` deflated (CRCs are not checked, so zeros). */
function pngWith(width: number, height: number, raw: Buffer) {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type, "latin1"), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** The message prepareLogoUpload refuses these bytes with, or null when it accepts them */
function refusal(bytes: Buffer) {
  try {
    logo.prepareLogoUpload(bytes);
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(logo.LogoRefusal);
    return (err as Error).message;
  }
}

describe("logoInfo", () => {
  it("reads a PNG's size from its IHDR", () => {
    expect(logo.logoInfo(PNG)).toEqual({ kind: "png", contentType: "image/png", width: 20, height: 10 });
  });

  it("reads a JPEG's size from SOF0 and SOF2, past other segments and a fill byte", () => {
    expect(logo.logoInfo(jpeg(0xc0, 300, 120))).toEqual({ kind: "jpg", contentType: "image/jpeg", width: 300, height: 120 });
    expect(logo.logoInfo(jpeg(0xc2, 640, 480))).toMatchObject({ kind: "jpg", width: 640, height: 480 });
  });

  it("is null for other formats, an SVG, and headers without a readable size", () => {
    expect(logo.logoInfo(Buffer.from("GIF89a...."))).toBeNull();
    expect(logo.logoInfo(Buffer.from(SVG))).toBeNull();
    expect(logo.logoInfo(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]))).toBeNull(); // PNG signature only
    expect(logo.logoInfo(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]))).toBeNull(); // scan before any frame
    expect(logo.logoInfo(jpeg(0xc0, 0, 120))).toBeNull(); // zero width
  });
});

describe("prepareLogoUpload", () => {
  it("keeps a PNG and a JPEG byte for byte", () => {
    expect(logo.prepareLogoUpload(PNG)).toEqual({ bytes: PNG, kind: "png" });
    const jpg = jpeg(0xc0, 300, 120);
    expect(logo.prepareLogoUpload(jpg)).toEqual({ bytes: jpg, kind: "jpg" });
  });

  it("accepts exactly 262,144 bytes and refuses one more", () => {
    const padded = (size: number) => Buffer.concat([PNG, Buffer.alloc(size - PNG.length)]);
    expect(refusal(padded(262_144))).toBeNull();
    expect(refusal(padded(262_145))).toBe("The file is larger than 256 KB.");
  });

  it("accepts exactly 4 megapixels and refuses more", () => {
    expect(refusal(pngClaiming(2000, 2000))).toBeNull();
    expect(refusal(pngClaiming(2001, 2000))).toBe("The image is larger than 4 megapixels.");
    expect(refusal(jpeg(0xc2, 4000, 1001))).toBe("The image is larger than 4 megapixels.");
  });

  it.each([
    ["an empty file", Buffer.alloc(0), "The file is empty."],
    ["a GIF", Buffer.from("GIF89a...."), "Only PNG or JPEG files can be used as the logo. Save an SVG logo as PNG first."],
    ["an SVG", Buffer.from(SVG), "Only PNG or JPEG files can be used as the logo. Save an SVG logo as PNG first."],
    ["a PNG signature with too few bytes", Buffer.from([0x89, 0x50, 0x4e, 0x47]), "Only PNG or JPEG files can be used as the logo. Save an SVG logo as PNG first."],
    ["a PNG without IHDR", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), "The image size could not be read."],
    ["a JPEG without a frame", Buffer.from([0xff, 0xd8, 0xff, 0xd9]), "The image size could not be read."],
    ["a 1 × 1 PNG whose data unpacks to 1 MB", pngWith(1, 1, Buffer.alloc(1_048_576)), "The image data is larger than its size allows."],
    ["a PNG whose data is no zlib stream", Buffer.concat([pngWith(1, 1, Buffer.alloc(5)).subarray(0, 41), Buffer.from("not zlib"), Buffer.alloc(16)]), "The image data could not be read."],
  ])("refuses %s", (_name, bytes, message) => {
    expect(refusal(bytes)).toBe(message);
  });

  it("accepts a PNG whose data fits its header size", () => {
    expect(refusal(pngWith(2, 2, Buffer.alloc(2 * (1 + 2 * 4))))).toBeNull();
  });
});

describe("stored logo", () => {
  const dirs: string[] = [];
  /** A fresh, empty data directory */
  const dataDir = () => {
    const d = mkdtempSync(join(tmpdir(), "idemflow-customer-logo-"));
    dirs.push(d);
    return d;
  };
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  it("reads as absent when no file is stored", () => {
    expect(logo.readStoredLogo(dataDir())).toEqual({ status: "absent" });
  });

  it("reads as unreadable when the file cannot be read or is no PNG or JPEG", () => {
    const d = dataDir();
    mkdirSync(join(d, logo.LOGO_FILE_NAME));
    expect(logo.readStoredLogo(d)).toEqual({ status: "unreadable", reason: "the file could not be read (EISDIR)" });
    const e = dataDir();
    writeFileSync(join(e, logo.LOGO_FILE_NAME), "<svg></svg>");
    expect(logo.readStoredLogo(e)).toEqual({ status: "unreadable", reason: "the file is not a readable PNG or JPEG image" });
  });

  it("writes atomically, reads back, and removes idempotently", () => {
    const d = dataDir();
    logo.writeStoredLogo(d, PNG);
    expect(readdirSync(d)).toEqual(["customer-logo"]);
    const stored = logo.readStoredLogo(d);
    expect(stored).toEqual({ status: "ok", bytes: PNG, kind: "png", contentType: "image/png", width: 20, height: 10 });
    expect(logo.logoHash(PNG)).toMatch(/^[0-9a-f]{12}$/);
    logo.removeStoredLogo(d);
    expect(logo.readStoredLogo(d)).toEqual({ status: "absent" });
    expect(() => logo.removeStoredLogo(d)).not.toThrow();
  });
});

describe("mailLogoSize", () => {
  it.each([
    [400, 100, 160, 40],
    [100, 400, 10, 40],
    [180, 40, 180, 40],
    [20, 20, 40, 40],
    [2000, 1, 180, 1],
  ])("fits %i × %i into the 180 × 40 box as %i × %i", (w, h, width, height) => {
    expect(logo.mailLogoSize(w, h)).toEqual({ width, height });
  });
});

describe("buildMailMessage", () => {
  const IMG = '<img src="cid:customer-logo" alt="Contoso" class="idf-logo" width="80" height="40" style="max-height:40px;">';
  const BODY = `<table><tr><td>Signature</td><td align="right">${IMG}</td></tr></table>`;
  const OK = { status: "ok", bytes: PNG, kind: "png", contentType: "image/png", width: 20, height: 10 };
  const message = (body: string, stored: unknown) => logo.buildMailMessage({ to: ["a@contoso.example"], subject: "S", body }, stored);

  it("leaves a body without the logo reference untouched and attaches nothing", () => {
    expect(message("<p>Hello</p>", OK)).toEqual({
      subject: "S",
      body: { contentType: "HTML", content: "<p>Hello</p>" },
      toRecipients: [{ emailAddress: { address: "a@contoso.example" } }],
    });
  });

  it("attaches the stored logo inline and sizes its <img> from the same read", () => {
    // The block was built for an 80 × 40 logo; the stored one is 20 × 10, so it shows at 80 × 40 still,
    // and a square replacement shows at 40 × 40 instead of being squashed into 80 × 40.
    expect(message(BODY, OK)).toMatchObject({
      body: { content: BODY },
      attachments: [
        {
          "@odata.type": "#microsoft.graph.fileAttachment",
          name: "logo.png",
          contentType: "image/png",
          contentBytes: PNG.toString("base64"),
          isInline: true,
          contentId: "customer-logo",
        },
      ],
    });
    expect(message(BODY, { ...OK, width: 200, height: 200 }).body.content).toContain('width="40" height="40"');
    const jpg = jpeg(0xc0, 300, 120);
    expect(message(BODY, { ...OK, bytes: jpg, kind: "jpg", contentType: "image/jpeg" }).attachments[0]).toMatchObject({ name: "logo.jpg", contentType: "image/jpeg" });
  });

  it.each([[{ status: "absent" }], [{ status: "unreadable", reason: "x" }], [null]])("removes the logo <img> and attaches nothing when the logo is %o", (stored) => {
    const result = message(BODY, stored);
    expect(result.body.content).toBe('<table><tr><td>Signature</td><td align="right"></td></tr></table>');
    expect(result).not.toHaveProperty("attachments");
  });
});
