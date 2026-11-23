// 재포착 표시(2026-11-23, 35). 화면 표시만 하고 판정에는 쓰지 않는다.
// 직전 포착 = 같은 종목의 overnight_screening_items 중 이번 날짜보다 앞선 가장 늦은 행.
// 경과 거래일 = trading_calendar(YYYYMMDD 오름차순) 안에서의 인덱스 차이.

export type RecaptureInfo =
  | { kind: "first" }
  | { kind: "recapture"; prevDate: string; prevClassification: string; tradingDaysAgo: number | null };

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

export function recaptureLabel(info: RecaptureInfo): string {
  if (info.kind === "first") return "첫 포착";
  const cls = CLASS_LABEL[info.prevClassification] ?? info.prevClassification;
  const ago = info.tradingDaysAgo === null ? `${info.prevDate.slice(4, 6)}/${info.prevDate.slice(6, 8)}` : `${info.tradingDaysAgo}거래일 전`;
  return `재포착 · ${ago} 포착(${cls})`;
}
