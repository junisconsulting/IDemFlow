// Pauses this process while a second process shares its data directory (ADR 0029, spec
// multi-instance-scheduler). Every process announces itself with a heartbeat file in
// DATA_DIR/instances/ and reads only the listing of that folder: on the App Service share,
// creating, deleting and listing files is what a live test found reliable, never replacing one.
//
// While paused, no job starts and nothing is saved; reads go on. The server asks `isPaused()`
// before every run and save, and `pausedSince()` for /api/health.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const HEARTBEAT_MS = 15_000;
// Live test 2026-12-08: a new foreign file showed in a listing within 124 ms; plus 2 s (decision 29).
const BOOT_WAIT_MS = 2_125;
const FRESH_MS = 60_000;
const STALE_MS = 10 * 60_000;
// Own last good heartbeat older than this pauses (decision 30): the others no longer see a fresh file.
const OWN_STALE_MS = 30_000;
const NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(\d{13})$/;

const PAUSE_SENTENCE =
  "IDemFlow cannot save right now: it is starting, or it is running more than once on this data directory. Try again in a minute.";

/**
 * Judges one listing of the instances folder for the process `ownId` at time `now` (epoch ms).
 * A foreign file whose time is within a minute of now, either way, means another process is
 * alive; one more than 10 minutes off, either way, is left over and may be deleted. A name that
 * does not parse is ignored and never deleted, and own files are never judged.
 */
function judgeListing(ownId, names, now) {
  let foreign = false;
  const stale = [];
  for (const name of names) {
    const m = NAME.exec(name);
    if (!m || m[1] === ownId) continue;
    const off = Math.abs(now - Number(m[2]));
    if (off <= FRESH_MS) foreign = true;
    else if (off > STALE_MS) stale.push(name);
  }
  return { foreign, stale };
}

/** The error a store read throws when it finds its file missing or unparseable while paused. */
function pausedError() {
  const err = new Error(PAUSE_SENTENCE);
  err.paused = true;
  return err;
}

/**
 * The heartbeat and the pause state of this process. `start()` begins the heartbeat (call it
 * when the server listens); `onAlone` runs once, the first time the process knows it is alone
 * (boot recovery). `now` and `log` are injectable for tests.
 */
function createInstanceGuard({ dataDir, onAlone, onReady, log = console, now = Date.now }) {
  const dir = path.join(dataDir, "instances");
  const id = crypto.randomUUID();
  let booting = true;
  let pausedAt = null; // epoch ms the reported pause began, or null
  let cause = null; // why it pauses, for the log
  let emptyInARow = 0;
  let lastGood = 0; // epoch ms of the last heartbeat that wrote its file and read the listing
  let prev = null; // own file of the previous heartbeat
  let aloneOnce = false;
  let bootTimer = null;
  let timer = null;

  /** Enters the pause (logged once) or keeps it, records why, and restarts the count of empty listings. */
  const pause = (why) => {
    if (pausedAt === null) {
      pausedAt = now();
      log.warn(`[Instances] Paused jobs and saving: ${why}.`);
    }
    cause = why;
    emptyInARow = 0;
  };

  /** Runs the boot work the first time the process is alone, never twice. */
  const runAloneOnce = () => {
    if (aloneOnce) return;
    aloneOnce = true;
    if (onAlone) onAlone();
  };

  /** One heartbeat: create the new file before deleting the previous one, then judge the listing. */
  const beat = () => {
    let names;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const name = `${id}.${now()}`;
      fs.writeFileSync(path.join(dir, name), "", { flag: "wx" });
      if (prev) removeQuietly(prev);
      prev = name;
      names = fs.readdirSync(dir);
      lastGood = now();
    } catch (err) {
      pause(`the heartbeat in ${dir} failed (${err.code || err.message})`);
      return;
    }
    const { foreign, stale } = judgeListing(id, names, now());
    for (const name of stale) removeQuietly(name);
    if (foreign) {
      pause("another process uses this data directory");
      return;
    }
    if (pausedAt !== null && ++emptyInARow < 2) return; // decision 29: two empty listings in a row
    if (pausedAt !== null) log.log("[Instances] Alone again: jobs and saving resume.");
    pausedAt = null;
    cause = null;
    emptyInARow = 0;
  };

  /** Deletes one own or stale file; one that is already gone is no failure. */
  const removeQuietly = (name) => {
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch (err) {
      if (err.code !== "ENOENT") log.warn(`[Instances] Could not delete ${name}: ${err.code || err.message}`);
    }
  };

  /** A heartbeat that stopped succeeding pauses, even when its timer never fired (decision 30). */
  const checkOwnStale = () => {
    if (!booting && pausedAt === null && now() - lastGood > OWN_STALE_MS) pause("the own heartbeat is older than 30 seconds");
  };

  return {
    id,
    /** Begins the heartbeat; after the boot wait judges one listing (decision 39) and logs "ready". */
    start() {
      beat();
      bootTimer = setTimeout(() => {
        // The listing after the wait decides; a pause the first beat found stays until two empty ones.
        if (pausedAt === null) beat();
        booting = false;
        if (pausedAt === null) runAloneOnce();
        if (onReady) onReady(pausedAt !== null);
        timer = setInterval(() => {
          const wasPaused = pausedAt !== null;
          beat();
          if (wasPaused && pausedAt === null) runAloneOnce();
        }, HEARTBEAT_MS);
      }, BOOT_WAIT_MS);
    },
    /** True while booting or paused: no run starts and nothing is saved. */
    isPaused() {
      checkOwnStale();
      return booting || pausedAt !== null;
    },
    /** ISO time the reported pause began, or null; the boot wait alone is not reported (decision 27). */
    pausedSince() {
      checkOwnStale();
      return pausedAt === null ? null : new Date(pausedAt).toISOString();
    },
    /** Why the process is paused, for the scheduler's log line; null when it is not. */
    cause() {
      return cause;
    },
    /** Deletes every own file, for SIGTERM and SIGINT. */
    stop() {
      clearTimeout(bootTimer);
      clearInterval(timer);
      let names = [];
      try {
        names = fs.readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) if (name.startsWith(`${id}.`)) removeQuietly(name);
    },
  };
}

module.exports = { createInstanceGuard, judgeListing, pausedError, PAUSE_SENTENCE, HEARTBEAT_MS, BOOT_WAIT_MS };
