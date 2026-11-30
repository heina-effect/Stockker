// 촉매 태그(2026-11-30, 43). Open DART 공시를 당일·직전 거래일로 나눠 보여준다. 표시·관찰용이며 판정에 쓰지 않는다.

export const DART_TYPE_NAMES: Record<string, string> = {
  A: "정기공시",
  B: "주요사항보고",
  C: "발행공시",
  D: "지분공시",
  E: "기타공시",
  F: "외부감사관련",
  G: "펀드공시",
  H: "자산유동화",
  I: "거래소공시",
  J: "공정위공시",
};

export interface DisclosureItem {
  date: string; // 접수일 YYYYMMDD
  type: string | null; // 대분류 코드(A~J). 어느 대분류에도 안 걸리면 null
  typeName: string | null;
  report: string; // 보고서명
}

export interface DisclosureTag {
  checkedAt: string;
  today: string;
  prev: string;
  status: "ok" | "no_corp_code" | "error";
  items: DisclosureItem[];
}

function summarize(items: DisclosureItem[]): string {
  const counts = new Map<string, number>();
  for (const it of items) counts.set(it.report, (counts.get(it.report) ?? 0) + 1);
  return [...counts].map(([report, n]) => `${report} ${n}건`).join(", ");
}

/** "공시: 당일 단일판매ㆍ공급계약체결 1건 · 직전일 …" / "공시: 없음" */
export function disclosureLabel(tag: DisclosureTag): string {
  if (tag.status === "no_corp_code") return "공시: 조회 불가(DART 고유번호 없음)";
  if (tag.status === "error") return "공시: 조회 실패";
  const todays = tag.items.filter((i) => i.date === tag.today);
  const prevs = tag.items.filter((i) => i.date !== tag.today);
  if (todays.length === 0 && prevs.length === 0) return "공시: 없음";
  const parts = [];
  if (todays.length > 0) parts.push(`당일 ${summarize(todays)}`);
  if (prevs.length > 0) parts.push(`직전일 ${summarize(prevs)}`);
  return `공시: ${parts.join(" · ")}`;
}
