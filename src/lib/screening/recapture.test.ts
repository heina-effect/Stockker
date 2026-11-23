import { describe, expect, it } from "vitest";
import { describeRecapture, recaptureLabel, tradingDaysBetween } from "./recapture";

// 11/14·15 는 주말, 11/19 다음은 11/20(금) → 11/23(월)
const CAL = ["20261113", "20261116", "20261117", "20261118", "20261119", "20261120", "20261123"];

describe("재포착 표시", () => {
  it("직전 행이 없으면 첫 포착", () => {
    const info = describeRecapture(null, "20261123", CAL);
    expect(info).toEqual({ kind: "first" });
    expect(recaptureLabel(info)).toBe("첫 포착");
  });

  it("경과일은 trading_calendar 인덱스 차이다 — 주말을 세지 않는다", () => {
    expect(tradingDaysBetween("20261120", "20261123", CAL)).toBe(1);
    expect(tradingDaysBetween("20261113", "20261116", CAL)).toBe(1);
    expect(tradingDaysBetween("20261113", "20261123", CAL)).toBe(6);
  });

  it("재포착이면 경과 거래일과 직전 분류를 적는다", () => {
    const info = describeRecapture({ date: "20261118", classification: "exclude" }, "20261123", CAL);
    expect(info).toEqual({ kind: "recapture", prevDate: "20261118", prevClassification: "exclude", tradingDaysAgo: 3 });
    expect(recaptureLabel(info)).toBe("재포착 · 3거래일 전 포착(제외)");
    expect(recaptureLabel(describeRecapture({ date: "20261120", classification: "normal" }, "20261123", CAL))).toBe("재포착 · 1거래일 전 포착(정석)");
    expect(recaptureLabel(describeRecapture({ date: "20261117", classification: "aggressive" }, "20261123", CAL))).toBe("재포착 · 4거래일 전 포착(공격형)");
  });

  it("달력에 없는 날짜면 경과일 대신 날짜를 적는다", () => {
    const info = describeRecapture({ date: "20261001", classification: "exclude" }, "20261123", CAL);
    expect(info).toMatchObject({ kind: "recapture", tradingDaysAgo: null });
    expect(recaptureLabel(info)).toBe("재포착 · 10/01 포착(제외)");
  });
});
