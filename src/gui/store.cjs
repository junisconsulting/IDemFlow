// Shared JSON state-file helpers for every backend store
// (notification-config, automations, templates, posture overrides,
// PIM activation history, tenant registry).
//
// All admin-mutable state lives in JSON files under DATA_DIR. These two
// helpers give every store the same guarantees:
//   - a missing file reads as the caller's defaults, while a file that exists
//     but cannot be read or parsed throws instead of reading as defaults a
//     save would write back over it (readJsonOr)
//   - a crash mid-write never truncates a store (writeJsonAtomic)

const fs = require("fs");
const path = require("path");

// While another process shares DATA_DIR, a file can read as missing during its rename: then a
// read must fail instead of handing out defaults a save would write back (ADR 0029, decision 28).
// The instance guard installs the check when the server listens; it returns the error to throw.
let readRefusal = () => null;

/** Installs the check every store read consults when its file is missing or unparseable. */
function setReadRefusal(check) {
  readRefusal = check;
}

/** Throws while a missing or unparseable store must not read as empty (a paused process). */
function refuseMissingStore() {
  const err = readRefusal();
  if (err) throw err;
}

/**
 * Read and parse a JSON state file. Returns `fallback` when the file does not
 * exist — the caller decides what an empty store looks like (seed defaults,
 * empty shape, null) — except while paused, when it throws. A file that exists
 * but cannot be read (a share error) or parsed throws an error marked
 * `unreadableStore`: read as defaults, the next save would overwrite it.
 */
function readJsonOr(filePath, fallback) {
  let text;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch (err) {
    if (err.code !== "ENOENT") throw unreadableStore(filePath, err.code || err.message);
    refuseMissingStore();
    return fallback;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw unreadableStore(filePath, "it is not valid JSON");
  }
}

/** The error for a store file that exists but cannot be used; while paused, the pause's error instead. */
function unreadableStore(filePath, reason) {
  refuseMissingStore();
  const err = new Error(
    `IDemFlow cannot read ${path.basename(filePath)} (${reason}) and does not replace it with defaults. ` +
      "Try again in a minute; if it persists, restore the file from a backup, or remove it to start over with the defaults.",
  );
  err.unreadableStore = true;
  return err;
}

/**
 * Persist a store using an ATOMIC write: write to a temp file in the
 * SAME directory, then rename it over the target. rename() is atomic on
 * one volume, so readers always see either the old complete file or the
 * new complete file — never a truncated half-write. On failure the temp
 * file is cleaned up so no orphan is left behind.
 */
function writeJsonAtomic(filePath, data) {
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf-8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* temp file absent or already removed — nothing to do */
    }
    throw err;
  }
}

module.exports = { readJsonOr, writeJsonAtomic, setReadRefusal };
