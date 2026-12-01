import { describe, expect, it, vi } from "vitest";
import { formatResearchDate } from "./date-format";

describe("formatResearchDate", () => {
  it("formats non-today dates as yyyy.mm.dd", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-13T12:00:00+09:00"));
    expect(formatResearchDate("2026-04-30T09:00:00+09:00")).toBe("2026.04.30");
    vi.useRealTimers();
  });

  it("formats today dates as time only", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-13T12:00:00+09:00"));
    expect(formatResearchDate("2026-05-13T09:30:00+09:00")).toMatch(/09:30/);
    vi.useRealTimers();
  });

  it("judges today and the date in KST regardless of the viewer time zone", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-14T12:00:00+09:00"));
    // 2026-05-13T23:30Z = KST 05-14 08:30 → 오늘
    expect(formatResearchDate("2026-05-13T23:30:00Z")).toMatch(/08:30/);
    // 2026-05-13T14:59Z = KST 05-13 23:59 → 어제
    expect(formatResearchDate("2026-05-13T14:59:00Z")).toBe("2026.05.13");
    vi.useRealTimers();
  });
});
