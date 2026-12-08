/**
 * The instance guard (instance-guard.cjs, ADR 0029): how one listing of
 * DATA_DIR/instances/ is judged, and the pause state machine over a real
 * throwaway folder with fake timers. A wrong "alone" lets two processes write
 * one store, which loses data; a wrong delete removes another process's file.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { judgeListing, createInstanceGuard, HEARTBEAT_MS, BOOT_WAIT_MS } = createRequire(import.meta.url)("../instance-guard.cjs");

const OWN = randomUUID();
const OTHER = randomUUID();
const NOW = Date.UTC(2026, 11, 8, 12, 0, 0);
const MIN = 60_000;

describe("judgeListing", () => {
  it.each([
    ["one second old", -1_000, true, false],
    ["exactly 60 s old", -MIN, true, false],
    ["60 s and 1 ms old", -MIN - 1, false, false],
    ["exactly 10 min old", -10 * MIN, false, false],
    ["10 min and 1 ms old", -10 * MIN - 1, false, true],
    ["30 s in the future", 30_000, true, false],
    ["exactly 60 s in the future", MIN, true, false],
    ["60 s and 1 ms in the future", MIN + 1, false, false],
    ["exactly 10 min in the future", 10 * MIN, false, false],
    ["10 min and 1 ms in the future", 10 * MIN + 1, false, true],
  ])("judges a foreign file %s: fresh %s, stale %s", (_label, offset, fresh, stale) => {
    const name = `${OTHER}.${NOW + offset}`;
    expect(judgeListing(OWN, [name], NOW)).toEqual({ foreign: fresh, stale: stale ? [name] : [] });
  });

  it("never judges its own files, fresh or stale", () => {
    expect(judgeListing(OWN, [`${OWN}.${NOW}`, `${OWN}.${NOW - 20 * MIN}`], NOW)).toEqual({ foreign: false, stale: [] });
  });

  it("ignores a name that does not parse and never lists it as stale", () => {
    const old = NOW - 20 * MIN;
    const names = [
      "junk.txt",
      OTHER,
      `${OTHER}.`,
      `${OTHER}.${String(NOW).slice(1)}`, // 12 digits
      `${OTHER.toUpperCase()}.${NOW}`,
      `${OTHER}.${NOW}.tmp`,
      `${OTHER}.${old}.tmp`,
      `x${OTHER}.${old}`,
    ];
    expect(judgeListing(OWN, names, NOW)).toEqual({ foreign: false, stale: [] });
  });
});

describe("createInstanceGuard", () => {
  let dataDir: string;
  let instances: string;
  let guard: ReturnType<typeof createInstanceGuard>;
  let onAlone: ReturnType<typeof vi.fn>;
  let onReady: ReturnType<typeof vi.fn>;

  /** A heartbeat file of another process, dated `offset` ms from the fake now. */
  const foreignFile = (offset = 0) => {
    const name = `${OTHER}.${Date.now() + offset}`;
    writeFileSync(path.join(instances, name), "");
    return name;
  };
  const files = () => readdirSync(instances);

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    dataDir = mkdtempSync(path.join(tmpdir(), "idemflow-instance-guard-"));
    instances = path.join(dataDir, "instances");
    onAlone = vi.fn();
    onReady = vi.fn();
    guard = createInstanceGuard({ dataDir, onAlone, onReady, log: { warn: vi.fn(), log: vi.fn() }, now: () => Date.now() });
  });

  afterEach(() => {
    guard.stop();
    vi.useRealTimers();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("boots paused without reporting it, and is ready and alone after the boot wait", () => {
    guard.start();
    expect(guard.isPaused()).toBe(true);
    expect(guard.pausedSince()).toBeNull();
    expect(onAlone).not.toHaveBeenCalled();
    vi.advanceTimersByTime(BOOT_WAIT_MS);
    expect(guard.isPaused()).toBe(false);
    expect(onReady).toHaveBeenCalledWith(false);
    expect(onAlone).toHaveBeenCalledTimes(1);
  });

  it("pauses at the next heartbeat on a fresh foreign file, leaves only after two empty listings, and runs onAlone once", () => {
    guard.start();
    vi.advanceTimersByTime(BOOT_WAIT_MS);
    for (let round = 0; round < 2; round++) {
      const other = foreignFile();
      vi.advanceTimersByTime(HEARTBEAT_MS);
      expect(guard.isPaused()).toBe(true);
      expect(guard.pausedSince()).toBe(new Date(Date.now()).toISOString());
      rmSync(path.join(instances, other));
      vi.advanceTimersByTime(HEARTBEAT_MS);
      expect(guard.isPaused()).toBe(true); // one empty listing is not enough
      vi.advanceTimersByTime(HEARTBEAT_MS);
      expect(guard.isPaused()).toBe(false);
      expect(guard.pausedSince()).toBeNull();
    }
    expect(onAlone).toHaveBeenCalledTimes(1);
  });

  it("boots into a reported pause when another process is there, and runs onAlone once it is gone", () => {
    mkdirSync(instances);
    const other = foreignFile();
    guard.start();
    expect(guard.pausedSince()).not.toBeNull();
    vi.advanceTimersByTime(BOOT_WAIT_MS);
    expect(onReady).toHaveBeenCalledWith(true);
    expect(onAlone).not.toHaveBeenCalled();
    rmSync(path.join(instances, other));
    vi.advanceTimersByTime(2 * HEARTBEAT_MS);
    expect(guard.isPaused()).toBe(false);
    expect(onAlone).toHaveBeenCalledTimes(1);
  });

  it("deletes a stale foreign file at a heartbeat, keeps a name that does not parse, and stays alone", () => {
    guard.start();
    vi.advanceTimersByTime(BOOT_WAIT_MS);
    const stale = foreignFile(-11 * MIN);
    writeFileSync(path.join(instances, "junk.txt"), "");
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(files()).not.toContain(stale);
    expect(files()).toContain("junk.txt");
    expect(guard.isPaused()).toBe(false);
  });

  it("pauses when the heartbeat fails", () => {
    guard.start();
    vi.advanceTimersByTime(BOOT_WAIT_MS);
    rmSync(instances, { recursive: true });
    writeFileSync(instances, ""); // a file where the folder should be
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(guard.isPaused()).toBe(true);
    expect(guard.pausedSince()).not.toBeNull();
  });

  it("pauses when its own last heartbeat is older than 30 s, and leaves after two good ones", () => {
    guard.start();
    vi.advanceTimersByTime(BOOT_WAIT_MS);
    vi.setSystemTime(Date.now() + 30_001); // the clock moves on while no heartbeat ran (decision 30)
    expect(guard.isPaused()).toBe(true);
    expect(guard.pausedSince()).not.toBeNull();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(guard.isPaused()).toBe(true);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(guard.isPaused()).toBe(false);
  });

  it("stop() removes every own file and leaves foreign and unparseable ones", () => {
    guard.start();
    vi.advanceTimersByTime(BOOT_WAIT_MS + HEARTBEAT_MS);
    writeFileSync(path.join(instances, `${guard.id}.1`), ""); // an own leftover that does not parse
    const other = foreignFile();
    writeFileSync(path.join(instances, "junk.txt"), "");
    expect(files().some((name) => name.startsWith(guard.id))).toBe(true);
    guard.stop();
    expect(files().sort()).toEqual([other, "junk.txt"].sort());
    expect(existsSync(instances)).toBe(true);
  });
});
