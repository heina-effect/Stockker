// 재포착 표시(2026-11-23, 35). 화면 표시만 하고 판정에는 쓰지 않는다.
// 직전 포착 = 같은 종목의 overnight_screening_items 중 이번 날짜보다 앞선 가장 늦은 행.
// 경과 거래일 = trading_calendar(YYYYMMDD 오름차순) 안에서의 인덱스 차이.

// 첫 포착 이후 맥락(2026-11-25, 41). 22·33 과 같은 정의 — 분석 보류(excludedNotice)와 소급 시드 행은 세지 않는다.
export interface CaptureHistory {
  firstDate: string; // YYYYMMDD
  firstPrice: number | null; // 첫 포착 행의 entry_close. 0 이하면 null
  basePrice: number | null; // 이번 포착일 가격 기준으로 맞춘 첫 포착가(자본변동 반영). 비율을 모르면 null
  captureCount: number; // 이번 포착을 포함한 순번
}

export type RecaptureInfo =
  | { kind: "first" }
  | {
      kind: "recapture";
      prevDate: string;
      prevClassification: string;
      tradingDaysAgo: number | null;
      history?: CaptureHistory | null;
    };

export interface PrevCapture {
  date: string; // YYYYMMDD
  classification: string;
}

/** calendar 는 YYYYMMDD 오름차순. 두 날짜 중 하나라도 달력에 없으면 경과일은 null. */
export function tradingDaysBetween(prevDate: string, date: string, calendar: string[]): number | null {
  const a = calendar.indexOf(prevDate);
  const b = calendar.indexOf(date);
  if (a < 0 || b < 0) return null;
  return b - a;
}

export function describeRecapture(prev: PrevCapture | null, date: string, calendar: string[]): RecaptureInfo {
  if (!prev) return { kind: "first" };
  return {
    kind: "recapture",
    prevDate: prev.date,
    prevClassification: prev.classification,
    tradingDaysAgo: tradingDaysBetween(prev.date, date, calendar),
  };
}

const CLASS_LABEL: Record<string, string> = {
  normal: "정석",
  aggressive: "공격형",
  exclude: "제외",
  excludedNotice: "분석 보류",
};

export interface PastCaptureRow extends PrevCapture {
  entryClose: number | null;
  reasons: string[] | null;
}

/** 이번 날짜보다 앞선 행들에서 첫 포착과 순번을 만든다. 셀 행이 없으면 null. adjust 는 첫 포착일 가격 → 이번 날짜 기준 배율(모르면 null). */
export function describeCaptureHistory(
  rows: PastCaptureRow[],
  adjust: (firstDate: string) => number | null = () => 1
): CaptureHistory | null {
  const counted = rows
    .filter((r) => r.classification !== "excludedNotice" && !(r.reasons ?? []).some((x) => x.includes("과거 소급 시드")))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (counted.length === 0) return null;
  const first = counted[0];
  const firstPrice = first.entryClose !== null && first.entryClose > 0 ? first.entryClose : null;
  const factor = adjust(first.date);
  return {
    firstDate: first.date,
    firstPrice,
    basePrice: firstPrice === null || factor === null ? null : firstPrice * factor,
    captureCount: counted.length + 1,
  };
}

/** "첫 포착 11/12 · 31,350원 · 이후 +34.1% · 4번째 포착" — 카드 표시 전용(판정 미사용). */
export function captureHistoryLabel(h: CaptureHistory, price: number): string {
  const mmdd = `${h.firstDate.slice(4, 6)}/${h.firstDate.slice(6, 8)}`;
  const won = h.firstPrice === null ? "가격 없음" : `${h.firstPrice.toLocaleString("ko-KR")}원`;
  const pct = h.basePrice !== null && h.basePrice > 0 && price > 0 ? (price / h.basePrice - 1) * 100 : null;
  const after = pct === null ? "이후 —" : `이후 ${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
  return `첫 포착 ${mmdd} · ${won} · ${after} · ${h.captureCount}번째 포착`;
}

export type RecaptureGap = "first" | "1-5" | "6-20" | "21+";

/** 재포착 간격 구간(2026-11-30, 43). 경과 거래일을 모르면 null. */
export function recaptureGap(info: RecaptureInfo): RecaptureGap | null {
  if (info.kind === "first") return "first";
  const d = info.tradingDaysAgo;
  if (d === null) return null;
  return d <= 5 ? "1-5" : d <= 20 ? "6-20" : "21+";
}

const GAP_LABEL: Record<RecaptureGap, string> = { first: "첫 포착", "1-5": "1~5", "6-20": "6~20", "21+": "21+" };

export function recaptureLabel(info: RecaptureInfo): string {
  if (info.kind === "first") return "첫 포착";
  const cls = CLASS_LABEL[info.prevClassification] ?? info.prevClassification;
  const ago = info.tradingDaysAgo === null ? `${info.prevDate.slice(4, 6)}/${info.prevDate.slice(6, 8)}` : `${info.tradingDaysAgo}거래일 전`;
  const gap = recaptureGap(info);
  return `재포착 · ${ago} 포착(${cls})${gap ? ` · 간격 ${GAP_LABEL[gap]}` : ""}`;
}
