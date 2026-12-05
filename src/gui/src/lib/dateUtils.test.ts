import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatRelativeTime } from "@/lib/dateUtils";

describe("formatRelativeTime", () => {
  const now = new Date(2026, 11, 3, 12);
  /** The ISO timestamp `days` days before `now`. */
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());

  it("writes one unit in the singular and more in the plural", () => {
    expect(formatRelativeTime(ago(7))).toBe("1 week ago");
    expect(formatRelativeTime(ago(14))).toBe("2 weeks ago");
    expect(formatRelativeTime(ago(30))).toBe("1 month ago");
    expect(formatRelativeTime(ago(60))).toBe("2 months ago");
    expect(formatRelativeTime(ago(362))).toBe("11 months ago");
    expect(formatRelativeTime(ago(365))).toBe("1 year ago");
    expect(formatRelativeTime(ago(800))).toBe("2 years ago");
  });

  it("keeps the day texts", () => {
    expect(formatRelativeTime(ago(0))).toBe("Today");
    expect(formatRelativeTime(ago(1))).toBe("Yesterday");
    expect(formatRelativeTime(ago(3))).toBe("3 days ago");
    expect(formatRelativeTime(null)).toBe("Never");
  });
});
