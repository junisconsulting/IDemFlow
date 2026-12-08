/**
 * The shared store read (store.cjs). A file that does not exist reads as the
 * caller's defaults; a file that exists but cannot be read or parsed throws,
 * because read as defaults the next save would write them over it (a share
 * error on App Service, a broken file). While the pause check refuses, the
 * pause's error wins, so a paused GET answers 503 (ADR 0029).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { readJsonOr, setReadRefusal } = require("../store.cjs") as {
  readJsonOr: (file: string, fallback: unknown) => unknown;
  setReadRefusal: (check: () => Error | null) => void;
};

const dir = mkdtempSync(path.join(tmpdir(), "idemflow-store-"));
const file = (name: string) => path.join(dir, name);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => setReadRefusal(() => null));

describe("readJsonOr", () => {
  it("reads a file, and a missing one as the fallback", () => {
    writeFileSync(file("ok.json"), JSON.stringify({ a: 1 }));
    expect(readJsonOr(file("ok.json"), null)).toEqual({ a: 1 });
    expect(readJsonOr(file("missing.json"), { seed: true })).toEqual({ seed: true });
  });

  it("throws on a file that is not valid JSON, names it, and leaves it alone", () => {
    writeFileSync(file("broken.json"), "{not json");
    const thrown = (() => {
      try {
        readJsonOr(file("broken.json"), {});
      } catch (err) {
        return err;
      }
    })();
    expect(thrown).toMatchObject({
      unreadableStore: true,
      message: expect.stringMatching(/^IDemFlow cannot read broken\.json \(it is not valid JSON\) and does not replace it with defaults\./),
    });
    expect(readFileSync(file("broken.json"), "utf-8")).toBe("{not json");
  });

  it("throws on a file that exists but cannot be read, with the error code", () => {
    mkdirSync(file("a-directory.json"));
    expect(() => readJsonOr(file("a-directory.json"), {})).toThrow(/cannot read a-directory\.json \(EISDIR\)/);
  });

  it("throws the pause's error instead while the check refuses, for a missing and a broken file", () => {
    const paused = Object.assign(new Error("paused"), { paused: true });
    setReadRefusal(() => paused);
    writeFileSync(file("broken2.json"), "{");
    expect(() => readJsonOr(file("missing.json"), {})).toThrow(paused);
    expect(() => readJsonOr(file("broken2.json"), {})).toThrow(paused);
    writeFileSync(file("ok2.json"), "{}");
    expect(readJsonOr(file("ok2.json"), null)).toEqual({});
  });
});
