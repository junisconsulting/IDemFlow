/**
 * The notification template store (notification-templates.cjs).
 *
 * The store keeps only what the admin set: subject or content where they
 * differ from the shipped default, and the Document and FAQ links. Everything
 * else comes from the code on every read. What is pinned here: reading never
 * writes; an untouched template, or one with only a link, follows the shipped
 * default whatever stale body, name or description the file holds (a frozen
 * copy once kept a changed button link from ever reaching an instance); an
 * edit persists only itself, untouched templates stay out of the file, and a
 * reset drops the edit and keeps the links; a stored template the layout
 * cannot render falls back alone, so a later save keeps every other edit.
 *
 * Each test starts from its own store. DATA_DIR is set before the module
 * loads: it fixes its store path at load.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

const dataDir = mkdtempSync(path.join(tmpdir(), "idemflow-templates-"));
process.env.DATA_DIR = dataDir;
const { readTemplates, updateNotificationTemplate, resetNotificationTemplate } = createRequire(import.meta.url)(
  "../notification-templates.cjs",
);
const storePath = path.join(dataDir, "notification-templates.json");
const KEY = "baseline-drift-changed";
const OTHER = "guest-deactivated";
const DOC = "https://example.com/doc";
const onDisk = () => JSON.parse(readFileSync(storePath, "utf8"));
const seed = (store: object) => writeFileSync(storePath, JSON.stringify(store));

beforeEach(() => rmSync(storePath, { force: true }));
afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

describe("notification template store", () => {
  it("reads the shipped defaults without writing a file", () => {
    const shipped = readTemplates()[KEY];
    expect(shipped.content.action.cta.href).toBe("{{driftOverviewUrl}}");
    expect(shipped.isCustomized).toBe(false);
    expect(existsSync(storePath)).toBe(false);
  });

  it("ignores a stored body, name and description, and fills a missing content object", () => {
    const shipped = readTemplates()[KEY];
    seed({ [KEY]: { name: "old", description: "old", body: "<p>stale</p>", documentUrl: DOC } });
    const read = readTemplates()[KEY];
    expect(read).toMatchObject({ name: shipped.name, description: shipped.description, body: shipped.body });
    expect(read.content).toEqual(shipped.content);
    expect(read.documentUrl).toBe(DOC);
    expect(read.isCustomized).toBe(false);
  });

  it("persists only what the admin changed, and a reset keeps the links", () => {
    const shipped = readTemplates()[KEY];
    seed({ [KEY]: { documentUrl: DOC } });

    // Saving a link with the shipped subject and content stores the link alone.
    updateNotificationTemplate(KEY, { subject: shipped.subject, content: shipped.content, faqUrl: "https://example.com/faq" });
    expect(Object.keys(onDisk()[KEY]).sort()).toEqual(["documentUrl", "faqUrl", "updatedAt"]);

    // A subject edit is stored; the content keeps following the code.
    updateNotificationTemplate(KEY, { subject: "Drift!" });
    expect(onDisk()[KEY].subject).toBe("Drift!");
    expect(onDisk()[KEY].content).toBeUndefined();
    expect(readTemplates()[KEY].isCustomized).toBe(true);
    expect(Object.keys(onDisk())).toEqual([KEY]);

    resetNotificationTemplate(KEY);
    expect(onDisk()[KEY]).toEqual({ documentUrl: DOC, faqUrl: "https://example.com/faq" });
    expect(readTemplates()[KEY].isCustomized).toBe(false);
  });

  it("falls back to the default for a template it cannot render, and keeps the other edits", () => {
    const shipped = readTemplates()[KEY];
    // `facts: [null]` makes the layout throw, as a hand edit could.
    seed({ [KEY]: { content: { ...shipped.content, facts: [null] } }, [OTHER]: { subject: "Mine", documentUrl: DOC } });

    const read = readTemplates();
    expect(read[KEY].body).toBe(shipped.body);
    expect(read[OTHER]).toMatchObject({ subject: "Mine", documentUrl: DOC });

    updateNotificationTemplate(KEY, { subject: "Drift!" });
    expect(onDisk()[OTHER]).toEqual({ subject: "Mine", documentUrl: DOC });
  });
});
