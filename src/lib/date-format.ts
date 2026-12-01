import { formatKstDateKey } from "@/lib/stocks/chart-utils";

// 장 기준 시각이라 보는 사람의 시간대가 아니라 KST 로 "오늘"과 시각을 판정한다
export function formatResearchDate(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (isNaN(date.getTime())) return "";

  const key = formatKstDateKey(date);
  if (key === formatKstDateKey(new Date())) {
    return date.toLocaleTimeString("ko-KR", {
      timeZone: "Asia/Seoul",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }

  return `${key.slice(0, 4)}.${key.slice(4, 6)}.${key.slice(6, 8)}`;
}
