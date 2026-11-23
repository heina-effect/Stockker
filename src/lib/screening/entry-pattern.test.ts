import { describe, expect, it } from "vitest";
import { computeEntryPattern, type DailyBarLike } from "./entry-pattern";

// 최신순 30봉. 기본 봉은 시가=종가 1000, 고저 1005/995, 거래량 1000(직전 20봉 평균 1000).
// 장대양봉(i=big): 1000 → 1120(+12%), 고가 1130, 저가 995(변동폭 135), 거래량 5000(평균의 5배). 몸통 중간값 1060.
// 조정기(i=1..big-1): 1100 횡보, 고가 1110, 저가 1080(변동폭 30), 거래량 300.
// 오늘(i=0): 시가 1110, 종가 1120 — 조정기 최고가 1110 을 넘는다.
type Over = { big?: number; adjVol?: number; adjLow?: number; todayClose?: number };
function bars({ big = 3, adjVol = 300, adjLow = 1080, todayClose = 1120 }: Over = {}): DailyBarLike[] {
  return Array.from({ length: 30 }, (_, i) => {
    if (i === 0) return { stck_oprc: 1110, stck_clpr: todayClose, stck_hgpr: Math.max(todayClose, 1110) + 5, stck_lwpr: 1105, acml_vol: 1000 };
    if (i === big) return { stck_oprc: 1000, stck_clpr: 1120, stck_hgpr: 1130, stck_lwpr: 995, acml_vol: 5000 };
    if (i < big) return { stck_oprc: 1100, stck_clpr: 1100, stck_hgpr: 1110, stck_lwpr: adjLow, acml_vol: adjVol };
    return { stck_oprc: 1000, stck_clpr: 1000, stck_hgpr: 1005, stck_lwpr: 995, acml_vol: 1000 };
  });
}

describe("computeEntryPattern — 눌림 재돌파 a~d", () => {
  it("a~d 를 모두 통과하면 pullback_rebreak 이고 상세값을 남긴다", () => {
    const r = computeEntryPattern(bars())!;
    expect(r.entryPattern).toBe("pullback_rebreak");
    expect(r.detail).toMatchObject({
      bigCandleIndex: 3,
      adjustmentDays: 2,
      a: { pass: true, bigCandleIndex: 3, bodyPct: 12, volumeMultiple: 5 },
      b: { pass: true, volumeRatio: 0.06, rangeRatio: 0.2222 },
      c: { pass: true, adjustmentLow: 1080, bodyMid: 1060 },
      d: { pass: true, todayClose: 1120, adjustmentHigh: 1110 },
    });
    expect(r.detail.closeVsBigHighPct).toBeCloseTo(((1120 - 1130) / 1130) * 100, 2);
  });

  it("장대양봉이 i=5 여도(6봉 창 끝) 통과한다", () => {
    const r = computeEntryPattern(bars({ big: 5 }))!;
    expect(r.entryPattern).toBe("pullback_rebreak");
    expect(r.detail.adjustmentDays).toBe(4);
  });

  it("a 만 미달 — 장대양봉이 6봉 창 밖(i=6)이면 surge", () => {
    const r = computeEntryPattern(bars({ big: 6 }))!;
    expect(r.entryPattern).toBe("surge");
    expect(r.detail.a.pass).toBe(false);
    expect(r.detail.bigCandleIndex).toBeNull();
  });

  it("b 만 미달 — 조정기 거래량이 장대양봉의 0.5 초과면 surge", () => {
    const r = computeEntryPattern(bars({ adjVol: 3000 }))!;
    expect(r.entryPattern).toBe("surge");
    expect(r.detail.a.pass).toBe(true);
    expect(r.detail.b.pass).toBe(false);
    expect(r.detail.c.pass).toBe(true);
    expect(r.detail.d.pass).toBe(true);
  });

  it("c 만 미달 — 조정기 최저가가 몸통 중간값 아래면 surge", () => {
    const r = computeEntryPattern(bars({ adjLow: 1050 }))!;
    expect(r.entryPattern).toBe("surge");
    expect(r.detail.b.pass).toBe(true); // 변동폭 60 ≤ 67.5
    expect(r.detail.c).toMatchObject({ pass: false, adjustmentLow: 1050, bodyMid: 1060 });
    expect(r.detail.d.pass).toBe(true);
  });

  it("d 만 미달 — 오늘 종가가 조정기 최고가 이하면 surge", () => {
    const r = computeEntryPattern(bars({ todayClose: 1110 }))!;
    expect(r.entryPattern).toBe("surge");
    expect(r.detail.b.pass).toBe(true);
    expect(r.detail.c.pass).toBe(true);
    expect(r.detail.d).toMatchObject({ pass: false, todayClose: 1110, adjustmentHigh: 1110 });
  });

  it("장대양봉이 i=1(어제)이면 조정기가 없어 surge", () => {
    const r = computeEntryPattern(bars({ big: 1 }))!;
    expect(r.entryPattern).toBe("surge");
    expect(r.detail).toMatchObject({ bigCandleIndex: 1, adjustmentDays: 0, a: { pass: false } });
    expect(r.detail.b.pass).toBeNull();
  });

  it("장대양봉이 i=0(오늘)이면 surge", () => {
    const b = bars({ big: 9 }); // 창 안에 다른 장대양봉 없음
    b[0] = { stck_oprc: 1000, stck_clpr: 1150, stck_hgpr: 1160, stck_lwpr: 995, acml_vol: 5000 };
    const r = computeEntryPattern(b)!;
    expect(r.entryPattern).toBe("surge");
    expect(r.detail).toMatchObject({ bigCandleIndex: 0, a: { pass: false } });
  });

  it("창 안에 장대양봉이 둘이면 가장 최근 것을 쓴다", () => {
    const b = bars({ big: 4 });
    b[1] = { stck_oprc: 1000, stck_clpr: 1120, stck_hgpr: 1130, stck_lwpr: 995, acml_vol: 5000 };
    const r = computeEntryPattern(b)!;
    expect(r.detail.bigCandleIndex).toBe(1);
    expect(r.entryPattern).toBe("surge");
  });

  it("봉이 없으면 null", () => {
    expect(computeEntryPattern([])).toBeNull();
  });
});
