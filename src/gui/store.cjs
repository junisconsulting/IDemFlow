// Shared JSON state-file helpers for every backend store
// (notification-config, automations, templates, posture overrides,
// PIM activation history, tenant registry).
//
// All admin-mutable state lives in JSON files under DATA_DIR. These two
// helpers give every store the same guarantees:
//   - a corrupted or missing file never crashes the server (readJsonOr)
//   - a crash mid-write never truncates a store (writeJsonAtomic)

const fs = require("fs");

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
 * Read and parse a JSON state file. Returns `fallback` when the file is
 * missing or unparseable — the caller decides what an empty store looks
 * like (seed defaults, empty shape, null) — except while paused, when it throws.
 */
function readJsonOr(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf-8"));
    }
  } catch {
    // Corrupted file — the caller's fallback applies.
  }
  refuseMissingStore();
  return fallback;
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

module.exports = { readJsonOr, writeJsonAtomic, setReadRefusal, refuseMissingStore };
