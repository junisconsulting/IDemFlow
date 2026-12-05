/**
 * Cleanup records (cleanup-records.cjs): the deletion date of a disable, the
 * verdict on each recorded object, and the fail-closed store (ADR 0020).
 *
 * Every branch of the verdict is pinned, because a wrong "delete" removes an
 * object the admin was promised would stay. The store must refuse a corrupt
 * or misshapen file on every method: read as empty, a run would forget what
 * it may delete and overwrite every other job's records.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const { deleteOnFor, deletionVerdict, createCleanupRecordsStore } = createRequire(import.meta.url)("../cleanup-records.cjs");

const dir = mkdtempSync(path.join(tmpdir(), "idemflow-cleanup-records-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const record = (over = {}) => ({
  kind: "guest",
  objectId: "obj-1",
  displayName: "Guest One",
  disabledAt: "2026-11-01T03:00:00.000Z",
  deleteOn: "2026-12-01",
  ...over,
});
const stillDisabled = { exists: true, disabled: true, lastSignIn: null, excluded: false };
const ctx = (over = {}) => ({ now: new Date("2026-12-01T03:00:00Z"), graceDays: 30, signInReadable: true, ...over });

describe("deleteOnFor", () => {
  it("adds the grace period to the UTC date of the disable", () => {
    expect(deleteOnFor("2026-11-01T23:30:00.000Z", 30)).toBe("2026-12-01");
    expect(deleteOnFor("2026-11-01T03:00:00.000Z", "90")).toBe("2027-01-30");
  });

  it("returns null for a grace period of 0 or anything that is not a positive number", () => {
    for (const grace of [0, "0", -5, "", "abc", undefined]) expect(deleteOnFor("2026-11-01T03:00:00.000Z", grace)).toBeNull();
  });
});

describe("deletionVerdict", () => {
  it("deletes a due, still disabled object without a sign-in since", () => {
    expect(deletionVerdict(record(), stillDisabled, ctx()).action).toBe("delete");
    // A sign-in before the disable does not count.
    expect(deletionVerdict(record(), { ...stillDisabled, lastSignIn: "2026-10-01T00:00:00Z" }, ctx()).action).toBe("delete");
  });

  it("keeps every record while the grace period is 0, even a due one", () => {
    for (const graceDays of [0, "0"]) {
      const v = deletionVerdict(record(), stillDisabled, ctx({ graceDays }));
      expect(v.action).toBe("keep");
      expect(v.reason).toMatch(/off/);
    }
  });

  it("keeps a record that is not yet due, without looking at the object", () => {
    const v = deletionVerdict(record(), null, ctx({ now: new Date("2026-11-30T23:59:59Z") }));
    expect(v).toEqual({ action: "keep", reason: "Deletion is due on 2026-12-01." });
  });

  it("keeps the record when the object could not be read", () => {
    const v = deletionVerdict(record(), { error: "503 Service Unavailable" }, ctx());
    expect(v.action).toBe("keep");
    expect(v.reason).toMatch(/503/);
  });

  it("drops the record of an object deleted by someone else (404)", () => {
    expect(deletionVerdict(record(), { exists: false }, ctx()).action).toBe("drop");
  });

  it("drops the record of a re-enabled object", () => {
    expect(deletionVerdict(record(), { ...stillDisabled, disabled: false }, ctx()).action).toBe("drop");
  });

  it("drops the record of an app now on the exclusion list", () => {
    expect(deletionVerdict(record({ kind: "app" }), { ...stillDisabled, excluded: true }, ctx()).action).toBe("drop");
  });

  it("keeps the record when the sign-in activity cannot be read", () => {
    const v = deletionVerdict(record(), stillDisabled, ctx({ signInReadable: false }));
    expect(v.action).toBe("keep");
    expect(v.reason).toMatch(/Sign-in activity could not be read/);
  });

  it("drops the record of an object that signed in after it was disabled", () => {
    expect(deletionVerdict(record(), { ...stillDisabled, lastSignIn: "2026-11-15T08:00:00Z" }, ctx()).action).toBe("drop");
  });

  it("never deletes on an unparseable sign-in date", () => {
    expect(deletionVerdict(record(), { ...stillDisabled, lastSignIn: "garbage" }, ctx()).action).not.toBe("delete");
  });

  it("deletes a due, still disabled app whatever the sign-in report shows", () => {
    const app = record({ kind: "app" });
    for (const fresh of [{ ...stillDisabled, lastSignIn: "2026-11-15T08:00:00Z" }, { ...stillDisabled, lastSignIn: "garbage" }]) {
      expect(deletionVerdict(app, fresh, ctx({ signInReadable: false }))).toEqual({ action: "delete", reason: "Disabled on 2026-11-01, due on 2026-12-01." });
    }
  });

  it("drops the record of an app that has an owner now, and keeps it when the owners could not be read", () => {
    const app = record({ kind: "app" });
    expect(deletionVerdict(app, { ...stillDisabled, hasOwner: true }, ctx())).toEqual({ action: "drop", reason: "The app has an owner now." });
    expect(deletionVerdict(app, { ...stillDisabled, hasOwner: false }, ctx()).action).toBe("delete");
    const v = deletionVerdict(app, { ...stillDisabled, ownersError: "Graph API 503" }, ctx());
    expect(v).toEqual({ action: "keep", reason: "Could not read the app's owners: Graph API 503" });
  });
});

describe("createCleanupRecordsStore", () => {
  it("reads empty without touching the disk", () => {
    const file = path.join(dir, "empty.json");
    const store = createCleanupRecordsStore(file);
    expect(store.read("auto-1")).toEqual({});
    store.drop("auto-1", "obj-1");
    store.dropAll("auto-1");
    expect(existsSync(file)).toBe(false);
  });

  it("adds, replaces, drops one record and drops a job's records without touching another job's", () => {
    const file = path.join(dir, "records.json");
    const store = createCleanupRecordsStore(file);
    store.add("auto-1", record());
    store.add("auto-1", record({ objectId: "obj-2", kind: "app" }));
    store.add("auto-2", record());
    store.add("auto-1", record({ deleteOn: "2027-01-01" }));
    expect(Object.keys(store.read("auto-1")).sort()).toEqual(["obj-1", "obj-2"]);
    expect(store.read("auto-1")["obj-1"].deleteOn).toBe("2027-01-01");
    expect(JSON.parse(readFileSync(file, "utf-8")).version).toBe(1);

    store.drop("auto-1", "obj-2");
    expect(Object.keys(store.read("auto-1"))).toEqual(["obj-1"]);
    store.dropAll("auto-1");
    expect(store.read("auto-1")).toEqual({});
    expect(Object.keys(store.read("auto-2"))).toEqual(["obj-1"]);
  });

  it("re-reads before every write, so another writer's records survive", () => {
    const file = path.join(dir, "concurrent.json");
    const store = createCleanupRecordsStore(file);
    store.add("auto-1", record());
    createCleanupRecordsStore(file).add("auto-2", record());
    store.add("auto-1", record({ objectId: "obj-2" }));
    expect(Object.keys(store.read("auto-2"))).toEqual(["obj-1"]);
  });

  it("refuses to write a record it could not trust later", () => {
    const store = createCleanupRecordsStore(path.join(dir, "invalid-add.json"));
    expect(() => store.add("auto-1", record({ deleteOn: "soon" }))).toThrow(/Not a cleanup record/);
    expect(() => store.add("auto-1", record({ kind: "user" }))).toThrow(/Not a cleanup record/);
  });

  it.each([
    ["corrupt JSON", "{not json"],
    ["no automations", JSON.stringify({ version: 1 })],
    ["automations as an array", JSON.stringify({ version: 1, automations: [] })],
    ["a job's records as an array", JSON.stringify({ version: 1, automations: { "auto-1": [] } })],
    ["a record without a deletion date", JSON.stringify({ version: 1, automations: { "auto-1": { "obj-1": { ...record(), deleteOn: undefined } } } })],
    ["a record under another object's id", JSON.stringify({ version: 1, automations: { "auto-1": { "obj-9": record() } } })],
  ])("fails closed on %s, on every method, and leaves the file alone", (_label, content) => {
    const file = path.join(dir, "broken.json");
    writeFileSync(file, content);
    const store = createCleanupRecordsStore(file);
    expect(() => store.read("auto-1")).toThrow(/cannot be read, so nothing was disabled or deleted/);
    expect(() => store.add("auto-1", record())).toThrow(/cannot be read/);
    expect(() => store.drop("auto-1", "obj-1")).toThrow(/cannot be read/);
    expect(() => store.dropAll("auto-1")).toThrow(/cannot be read/);
    expect(readFileSync(file, "utf-8")).toBe(content);
  });
});
