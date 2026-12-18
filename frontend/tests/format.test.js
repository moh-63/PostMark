import { describe, expect, it } from "vitest";
import { formatBytes, formatCoords, formatDateRange, formatDay, formatTime, plural } from "../src/format.js";

describe("formatDateRange", () => {
  it("shares month and year when it can", () => {
    expect(formatDateRange("2026-06-12", "2026-06-19")).toBe("12–19 Jun 2026");
  });
  it("spans months", () => {
    expect(formatDateRange("2026-06-28", "2026-07-03")).toBe("28 Jun – 3 Jul 2026");
  });
  it("spans years", () => {
    expect(formatDateRange("2025-12-30", "2026-01-02")).toBe("30 Dec 2025 – 2 Jan 2026");
  });
  it("handles one or no date", () => {
    expect(formatDateRange("2026-06-12", null)).toBe("12 Jun 2026");
    expect(formatDateRange(null, null)).toBe("");
  });
});

describe("dates never shift with the browser's time zone", () => {
  it("keeps the calendar day of the photo", () => {
    // Midnight local time in Lisbon must stay the 14th everywhere.
    expect(formatDay("2026-07-14")).toBe("Tue 14 Jul");
  });
});

describe("small formatters", () => {
  it("formats coordinates with hemispheres", () => {
    expect(formatCoords(38.7223, -9.1393)).toBe("38.7223°N · 9.1393°W");
    expect(formatCoords(-33.8688, 151.2093)).toBe("33.8688°S · 151.2093°E");
    expect(formatCoords(null, 1)).toBe("");
  });
  it("pluralises", () => {
    expect(plural(1, "photo")).toBe("1 photo");
    expect(plural(3, "city", "cities")).toBe("3 cities");
  });
  it("formats time and size", () => {
    expect(formatTime("2026-07-14T18:30:00")).toBe("18:30");
    expect(formatBytes(3_500_000)).toBe("3.5 MB");
  });
});
