/**
 * Cleanup records — what a cleanup job disabled, and when it may delete it.
 *
 * Inactive Guest Cleanup, Inactive App Lifecycle Notifications and Orphaned
 * App Cleanup delete only what they disabled themselves (ADR 0020): Graph
 * cannot say when an account or app was disabled, so every disable a job
 * makes in Live is recorded here with the deletion date its mail announced.
 * This module holds that store and the pure decision whether a recorded
 * object is deleted, kept or forgotten; the engine reads the tenant, deletes
 * and writes. No I/O happens at require time.
 */

const path = require("path");
const { readJsonOr, writeJsonAtomic } = require("./store.cjs");
const { addDays } = require("./app-attestation.cjs");

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The deletion date ("YYYY-MM-DD", UTC) of an object disabled at
 * `disabledAt` (ISO time), or null when the grace period is 0 — then the job
 * deletes nothing and writes no record (spec decision 6). Anything that is
 * not a positive number counts as 0, so a bad value never schedules a
 * deletion.
 */
function deleteOnFor(disabledAt, graceDays) {
  const days = Number(graceDays);
  if (!(days > 0)) return null;
  return addDays(new Date(disabledAt).toISOString().slice(0, 10), days);
}

/** Whether a value is a record this store can trust to decide a deletion by */
function isRecord(r) {
  return (
    r !== null &&
    typeof r === "object" &&
    (r.kind === "guest" || r.kind === "app") &&
    typeof r.objectId === "string" &&
    r.objectId !== "" &&
    typeof r.displayName === "string" &&
    typeof r.disabledAt === "string" &&
    !Number.isNaN(Date.parse(r.disabledAt)) &&
    typeof r.deleteOn === "string" &&
    DATE_ONLY.test(r.deleteOn)
  );
}

/** Whether a value is a plain object (not null, not an array) */
const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Decide what a run does with one record, from the object as read fresh now.
 *
 * `fresh` is `{ exists, disabled, lastSignIn, excluded, hasOwner, ownersError }`
 * (`lastSignIn` an ISO time or null, guests only; `excluded` apps only;
 * `hasOwner` / `ownersError` only where Orphaned App Cleanup re-read the
 * owners) or `{ error }` when the read failed;
 * it is not looked at before the record is due, so the caller may pass null
 * then. `ctx` is `{ now: Date, graceDays, signInReadable }`. Returns
 * `{ action: "delete" | "keep" | "drop", reason }`: "keep" leaves the record
 * for a later run, "drop" forgets it and the object is never deleted. Every
 * doubt ends in "keep" or "drop", never in "delete". What happens when the
 * delete itself fails is the caller's concern: the record stays.
 */
function deletionVerdict(record, fresh, ctx) {
  if (!(Number(ctx.graceDays) > 0)) return { action: "keep", reason: "Automatic deletion is off (grace period 0)." };
  const today = ctx.now.toISOString().slice(0, 10);
  if (today < record.deleteOn) return { action: "keep", reason: `Deletion is due on ${record.deleteOn}.` };
  if (fresh.error) return { action: "keep", reason: `Could not read the object: ${fresh.error}` };
  if (!fresh.exists) return { action: "drop", reason: "Already deleted by someone else." };
  if (!fresh.disabled) return { action: "drop", reason: "Enabled again since it was disabled." };
  if (fresh.excluded) return { action: "drop", reason: "On the exclusion list now." };
  if (fresh.ownersError) return { action: "keep", reason: `Could not read the app's owners: ${fresh.ownersError}` };
  if (fresh.hasOwner) return { action: "drop", reason: "The app has an owner now." };
  // A disabled app cannot obtain tokens, so the sign-in report decides only its selection (spec decision 3b).
  if (record.kind === "app") return { action: "delete", reason: `Disabled on ${record.disabledAt.slice(0, 10)}, due on ${record.deleteOn}.` };
  if (!ctx.signInReadable) return { action: "keep", reason: "Sign-in activity could not be read, so nothing is deleted in this run." };
  // Written as "not before or at" so an unparseable date never reads as "no sign-in since".
  if (fresh.lastSignIn && !(Date.parse(fresh.lastSignIn) <= Date.parse(record.disabledAt))) {
    return { action: "drop", reason: `Signed in on ${fresh.lastSignIn.slice(0, 10)}, after it was disabled.` };
  }
  return { action: "delete", reason: `Disabled on ${record.disabledAt.slice(0, 10)}, due on ${record.deleteOn}, no sign-in since.` };
}

/**
 * The records store (`cleanup-records.json` in DATA_DIR):
 * `{ version: 1, automations: { [automationId]: { [objectId]: record } } }`.
 * Every method re-reads the file first, so a write never undoes another
 * job's. A missing file reads empty; a file that exists but is corrupt or
 * has another shape throws on every method, so the caller stops the run
 * (spec decision 10): read as empty, the job would forget what it may delete
 * and overwrite the other jobs' records.
 */
function createCleanupRecordsStore(filePath) {
  /** The whole file, or the empty shape when there is none; throws on anything untrustworthy */
  const load = () => {
    let data = null;
    try {
      // A missing file is the empty shape; while paused, the pause's error instead (ADR 0029).
      data = readJsonOr(filePath, { version: 1, automations: {} });
    } catch (err) {
      if (!err.unreadableStore) throw err; // the pause's error; an unreadable file gets this store's own sentence below
    }
    const valid =
      isPlainObject(data) &&
      isPlainObject(data.automations) &&
      Object.values(data.automations).every(
        (records) => isPlainObject(records) && Object.entries(records).every(([id, r]) => isRecord(r) && r.objectId === id),
      );
    if (!valid) {
      throw new Error(
        `The cleanup records ${path.basename(filePath)} cannot be read, so nothing was disabled or deleted. ` +
          "Restore the file from a backup, or remove it: then nothing disabled so far is deleted automatically.",
      );
    }
    return data;
  };
  /** One automation's records of a loaded file, `{}` when it has none */
  const recordsOf = (data, automationId) => (Object.hasOwn(data.automations, automationId) ? data.automations[automationId] : {});
  // shortcut: every add and drop rewrites the whole file, fine for a few hundred records per run; batch the writes per stage when a tenant disables thousands at once.
  return {
    /** The automation's records, `{ [objectId]: record }` */
    read: (automationId) => recordsOf(load(), automationId),
    /** Record a disable; replaces an older record of the same object */
    add(automationId, record) {
      if (!isRecord(record)) throw new Error(`Not a cleanup record: ${JSON.stringify(record)}`);
      const data = load();
      data.automations[automationId] = { ...recordsOf(data, automationId), [record.objectId]: record };
      writeJsonAtomic(filePath, data);
    },
    /** Forget one object's record; no write when there is none */
    drop(automationId, objectId) {
      const data = load();
      const records = recordsOf(data, automationId);
      if (!Object.hasOwn(records, objectId)) return;
      delete records[objectId];
      writeJsonAtomic(filePath, data);
    },
    /** Forget every record of the automation (it was deleted); no write when it has none */
    dropAll(automationId) {
      const data = load();
      if (!Object.hasOwn(data.automations, automationId)) return;
      delete data.automations[automationId];
      writeJsonAtomic(filePath, data);
    },
  };
}

module.exports = { deleteOnFor, deletionVerdict, createCleanupRecordsStore };
