// 정석·공격형의 진입 유형 태그(2026-11-23, 35). 판정에는 쓰지 않는다 — 유형별로 따로 관찰하기 위한 표시다.
// 장대양봉 정의는 테마 신선도 조건 1과 같다(몸통 ≥ bigCandlePct, 거래량 ≥ 직전 20봉 평균 × bigCandleVolumeMultiple).
// 신선도 계산은 건드리지 않고, 탐색 창만 6봉(i=0~5)으로 넓힌 별도 함수다.
import { OVERNIGHT_CRITERIA as C } from "./overnight-criteria";

export type EntryPattern = "surge" | "pullback_rebreak";

/** KIS 일봉 원본 행. 최신순(i=0 이 오늘). */
export interface DailyBarLike {
  stck_oprc?: string | number;
  stck_hgpr?: string | number;
  stck_lwpr?: string | number;
  stck_clpr?: string | number;
  acml_vol?: string | number;
}

export const ENTRY_PATTERN_SEARCH_BARS = 6; // i=0~5
export const PULLBACK_MIN_BIG_INDEX = 2; // 장대양봉이 i=2~5 여야 조정기가 하루 이상 있다

export interface PatternDetail {
  searchBars: number;
  bigCandleIndex: number | null;
  adjustmentDays: number;
  a: { pass: boolean; bigCandleIndex: number | null; bodyPct: number | null; volumeMultiple: number | null };
  b: {
    pass: boolean | null;
    avgVolume: number | null;
    bigVolume: number | null;
    volumeRatio: number | null;
    avgRange: number | null;
    bigRange: number | null;
    rangeRatio: number | null;
  };
  c: { pass: boolean | null; adjustmentLow: number | null; bodyMid: number | null };
  d: { pass: boolean | null; todayClose: number; adjustmentHigh: number | null };
  closeVsBigHighPct: number | null;
}

const n = (v: unknown) => Number(v || 0);

// route.ts calculateAvgVolume 과 같다: 봉이 period 개 미만이면 0.
function avgVolume(candles: DailyBarLike[], period = 20): number {
  if (candles.length < period) return 0;
  return candles.slice(0, period).reduce((acc, c) => acc + n(c.acml_vol), 0) / period;
}

function bigCandleStats(candles: DailyBarLike[], i: number) {
  const c = candles[i];
  const open = n(c.stck_oprc);
  const bodyPct = open > 0 ? ((n(c.stck_clpr) - open) / open) * 100 : 0;
  const avg = avgVolume(candles.slice(i + 1), 20);
  const volumeMultiple = avg > 0 ? n(c.acml_vol) / avg : null;
  const isBig = bodyPct >= C.freshness.bigCandlePct && n(c.acml_vol) >= avg * C.freshness.bigCandleVolumeMultiple;
  return { isBig, bodyPct, volumeMultiple };
}

const round = (v: number, d = 4) => Number(v.toFixed(d));

/** 최신순 일봉으로 진입 유형을 정한다. 봉이 없으면 null. */
export function computeEntryPattern(candles: DailyBarLike[]): { entryPattern: EntryPattern; detail: PatternDetail } | null {
  if (!candles || candles.length === 0) return null;
  const todayClose = n(candles[0].stck_clpr);

  let bigIndex = -1;
  let bodyPct: number | null = null;
  let volumeMultiple: number | null = null;
  for (let i = 0; i < Math.min(ENTRY_PATTERN_SEARCH_BARS, candles.length); i++) {
    const s = bigCandleStats(candles, i);
    if (s.isBig) {
      bigIndex = i;
      bodyPct = round(s.bodyPct, 2);
      volumeMultiple = s.volumeMultiple === null ? null : round(s.volumeMultiple, 2);
      break; // 가장 최근 장대양봉
    }
  }

  const detail: PatternDetail = {
    searchBars: ENTRY_PATTERN_SEARCH_BARS,
    bigCandleIndex: bigIndex >= 0 ? bigIndex : null,
    adjustmentDays: 0,
    a: { pass: bigIndex >= PULLBACK_MIN_BIG_INDEX, bigCandleIndex: bigIndex >= 0 ? bigIndex : null, bodyPct, volumeMultiple },
    b: { pass: null, avgVolume: null, bigVolume: null, volumeRatio: null, avgRange: null, bigRange: null, rangeRatio: null },
    c: { pass: null, adjustmentLow: null, bodyMid: null },
    d: { pass: null, todayClose, adjustmentHigh: null },
    closeVsBigHighPct: null,
  };

  if (bigIndex < 0) return { entryPattern: "surge", detail };

  const big = candles[bigIndex];
  const bigHigh = n(big.stck_hgpr);
  detail.closeVsBigHighPct = bigHigh > 0 ? round(((todayClose - bigHigh) / bigHigh) * 100, 2) : null;

  if (bigIndex < PULLBACK_MIN_BIG_INDEX) return { entryPattern: "surge", detail };

  // 조정기: 장대양봉 다음날(i=bigIndex-1)부터 어제(i=1)까지
  const adj = candles.slice(1, bigIndex);
  detail.adjustmentDays = adj.length;

  const bigVolume = n(big.acml_vol);
  const bigRange = bigHigh - n(big.stck_lwpr);
  const avgVol = adj.reduce((acc, c) => acc + n(c.acml_vol), 0) / adj.length;
  const avgRange = adj.reduce((acc, c) => acc + (n(c.stck_hgpr) - n(c.stck_lwpr)), 0) / adj.length;
  const ratio = C.freshness.contractionRatio;
  detail.b = {
    pass: avgVol <= bigVolume * ratio && avgRange <= bigRange * ratio,
    avgVolume: round(avgVol, 2),
    bigVolume,
    volumeRatio: bigVolume > 0 ? round(avgVol / bigVolume) : null,
    avgRange: round(avgRange, 2),
    bigRange,
    rangeRatio: bigRange > 0 ? round(avgRange / bigRange) : null,
  };

  const bodyMid = (n(big.stck_oprc) + n(big.stck_clpr)) / 2;
  const adjLow = Math.min(...adj.map((c) => n(c.stck_lwpr)));
  detail.c = { pass: adjLow >= bodyMid, adjustmentLow: adjLow, bodyMid };

  const adjHigh = Math.max(...adj.map((c) => n(c.stck_hgpr)));
  detail.d = { pass: todayClose > adjHigh, todayClose, adjustmentHigh: adjHigh };

  const all = detail.a.pass && detail.b.pass === true && detail.c.pass === true && detail.d.pass === true;
  return { entryPattern: all ? "pullback_rebreak" : "surge", detail };
}

export const ENTRY_PATTERN_LABEL: Record<EntryPattern, string> = {
  surge: "급등형",
  pullback_rebreak: "눌림 재돌파형",
};
