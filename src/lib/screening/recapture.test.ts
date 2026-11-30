import { describe, expect, it } from "vitest";
import { captureHistoryLabel, describeCaptureHistory, describeRecapture, recaptureGap, recaptureLabel, tradingDaysBetween, type PastCaptureRow } from "./recapture";
import { isTailWarn } from "./overnight-criteria";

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
    expect(recaptureLabel(info)).toBe("재포착 · 3거래일 전 포착(제외) · 간격 1~5");
    expect(recaptureLabel(describeRecapture({ date: "20261120", classification: "normal" }, "20261123", CAL))).toBe("재포착 · 1거래일 전 포착(정석) · 간격 1~5");
    expect(recaptureLabel(describeRecapture({ date: "20261117", classification: "aggressive" }, "20261123", CAL))).toBe("재포착 · 4거래일 전 포착(공격형) · 간격 1~5");
  });

  it("달력에 없는 날짜면 경과일 대신 날짜를 적는다", () => {
    const info = describeRecapture({ date: "20261001", classification: "exclude" }, "20261123", CAL);
    expect(info).toMatchObject({ kind: "recapture", tradingDaysAgo: null });
    expect(recaptureLabel(info)).toBe("재포착 · 10/01 포착(제외)");
  });
});

describe("첫 포착 이후 맥락(41, 판정 미사용)", () => {
  const row = (date: string, entryClose: number | null, classification = "exclude", reasons: string[] = []): PastCaptureRow => ({ date, entryClose, classification, reasons });

  it("지니언스 11/25 형태: 첫 포착 11/12, 4번째 포착", () => {
    const h = describeCaptureHistory([row("20261118", 38450, "aggressive"), row("20261113", 34300), row("20261112", 31350)])!;
    expect(h).toEqual({ firstDate: "20261112", firstPrice: 31350, basePrice: 31350, captureCount: 4 });
    expect(captureHistoryLabel(h, 42050)).toBe("첫 포착 11/12 · 31,350원 · 이후 +34.1% · 4번째 포착");
    expect(captureHistoryLabel(h, 30000)).toBe("첫 포착 11/12 · 31,350원 · 이후 -4.3% · 4번째 포착");
  });

  it("분석 보류와 소급 시드 행은 세지 않는다", () => {
    const h = describeCaptureHistory([row("20260703", 900, "exclude", ["과거 소급 시드 입력"]), row("20260710", 950, "excludedNotice"), row("20261112", 1000)])!;
    expect(h).toMatchObject({ firstDate: "20261112", captureCount: 2 });
    expect(describeCaptureHistory([row("20260710", 950, "excludedNotice")])).toBeNull();
  });

  it("첫 포착가가 0 이거나 자본변동 비율을 모르면 수익률을 만들지 않는다", () => {
    expect(captureHistoryLabel(describeCaptureHistory([row("20260702", 0)])!, 1000)).toBe("첫 포착 07/02 · 가격 없음 · 이후 — · 2번째 포착");
    expect(captureHistoryLabel(describeCaptureHistory([row("20260702", 1000)], () => null)!, 1000)).toBe("첫 포착 07/02 · 1,000원 · 이후 — · 2번째 포착");
  });

  it("자본변동 배율(5:1 병합)을 반영한다", () => {
    expect(captureHistoryLabel(describeCaptureHistory([row("20260702", 1000)], () => 5)!, 5500)).toBe("첫 포착 07/02 · 1,000원 · 이후 +10.0% · 2번째 포착");
  });

  it("윗꼬리 경고색은 정석·공격형 7% 이상만", () => {
    expect(isTailWarn("normal", 7)).toBe(true);
    expect(isTailWarn("aggressive", 14.6)).toBe(true);
    expect(isTailWarn("normal", 6.99)).toBe(false);
    expect(isTailWarn("exclude", 20)).toBe(false);
  });
});

describe("재포착 간격 구간(43)", () => {
  const r = (d: number | null) => ({ kind: "recapture" as const, prevDate: "20261101", prevClassification: "exclude", tradingDaysAgo: d });
  it("경계값을 구간으로 나눈다", () => {
    expect(recaptureGap({ kind: "first" })).toBe("first");
    expect([1, 5, 6, 20, 21].map((d) => recaptureGap(r(d)))).toEqual(["1-5", "1-5", "6-20", "6-20", "21+"]);
    expect(recaptureGap(r(null))).toBeNull();
    expect(recaptureLabel(r(21))).toBe("재포착 · 21거래일 전 포착(제외) · 간격 21+");
  });
});
