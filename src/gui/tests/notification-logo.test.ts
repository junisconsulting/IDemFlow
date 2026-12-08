/**
 * The mail's customer logo block (buildLogoHtml in notification-templates.cjs,
 * decision 24 of spec .scratch/customer-logo-upload).
 *
 * What is pinned: the stored logo's natural size is fitted into the 180 × 40
 * box with one scale for both sides (wide, tall, exact, square), no block
 * without a size, the alt text escaped, and the image is the inline
 * attachment `cid:customer-logo`.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { buildLogoHtml } = require("../notification-templates.cjs");

/** The width and height attributes the block renders */
function renderedSize(html: string) {
  const match = /width="(\d+)" height="(\d+)"/.exec(html);
  return match && { width: Number(match[1]), height: Number(match[2]) };
}

describe("buildLogoHtml", () => {
  it.each([
    // Wide: the width hits 180 first.
    [1000, 100, 180, 18],
    // Tall: the height hits 40 first.
    [100, 400, 10, 40],
    [180, 40, 180, 40],
    [512, 512, 40, 40],
    // Small images are scaled up into the box too.
    [1, 1, 40, 40],
  ])("fits %i × %i into 180 × 40 as %i × %i", (width, height, renderW, renderH) => {
    expect(renderedSize(buildLogoHtml({ width, height }))).toEqual({ width: renderW, height: renderH });
  });

  it.each([
    [{}],
    [{ width: 0, height: 40 }],
    [{ width: 100, height: -1 }],
    [{ width: "wide", height: 40 }],
  ])("renders nothing without a positive size: %j", (args) => {
    expect(buildLogoHtml(args)).toBe("");
  });

  it("points at the inline attachment and escapes the alt text", () => {
    const html = buildLogoHtml({ width: 200, height: 50, altText: `Contoso "R&D" <Logo>` });
    expect(html).toContain('src="cid:customer-logo"');
    expect(html).toContain('alt="Contoso &quot;R&amp;D&quot; &lt;Logo&gt;"');
    expect(html).toContain('class="idf-logo"');
  });

  it("falls back to a generic alt text", () => {
    expect(buildLogoHtml({ width: 200, height: 50 })).toContain('alt="Customer logo"');
  });
});
