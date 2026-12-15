import { describe, expect, it } from "vitest";
import { checkPeriod, inCheckPeriod } from "../src/lib/period";

describe("台灣時間查核期間", () => {
  it("2026 年查詢涵蓋 2025-01-01 至當日", () => {
    expect(checkPeriod(new Date("2026-12-15T01:00:00Z"))).toMatchObject({ start: "2025-01-01", end: "2026-12-15" });
  });
  it("跨年以台灣時間計算：UTC 12/31 17:00 已是台灣 1/1", () => {
    expect(checkPeriod(new Date("2026-12-31T17:00:00Z"))).toMatchObject({ start: "2026-01-01", end: "2027-01-01" });
    expect(inCheckPeriod("2025-12-31", new Date("2026-12-31T17:00:00Z"))).toBe(false);
  });
});
