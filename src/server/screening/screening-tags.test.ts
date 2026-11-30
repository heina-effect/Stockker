import { describe, expect, it, vi } from "vitest";

vi.mock("@/data/dart/corp-master.json", () => ({ default: { "263860": { corp_code: "00962223" } } }));
vi.mock("@/lib/supabase/client", () => ({ getSupabaseAdmin: () => null }));

import { fetchDisclosureTag, observationLine } from "./screening-tags";
import { disclosureLabel } from "@/lib/screening/disclosure-tag";

const list = [
  { rcept_no: "1", rcept_dt: "20261130", report_nm: "단일판매ㆍ공급계약체결" },
  { rcept_no: "2", rcept_dt: "20261127", report_nm: "임원ㆍ주요주주특정증권등소유상황보고서" },
];
// 대분류 필터별 응답: I 는 없음, B 는 1번, D 는 2번
const byType: Record<string, typeof list> = { B: [list[0]], D: [list[1]] };

function fakeFetch() {
  const calls: string[] = [];
  const f = vi.fn(async (url: string) => {
    const ty = new URL(url).searchParams.get("pblntf_ty");
    calls.push(ty ?? "-");
    const rows = ty ? byType[ty] ?? [] : list;
    return { ok: true, json: async () => (rows.length ? { status: "000", list: rows } : { status: "013" }) } as Response;
  });
  return { f: f as unknown as typeof fetch, calls };
}

describe("촉매 태그(43)", () => {
  it("대분류를 찾을 때까지만 묻고 당일·직전일로 나눠 적는다", async () => {
    process.env.DART_API_KEY = "k";
    const { f, calls } = fakeFetch();
    const tag = await fetchDisclosureTag("263860", "20261130", "20261127", f);
    expect(calls).toEqual(["-", "I", "B", "D"]);
    expect(tag.status).toBe("ok");
    expect(tag.items.map((i) => [i.type, i.typeName])).toEqual([["B", "주요사항보고"], ["D", "지분공시"]]);
    expect(disclosureLabel(tag)).toBe("공시: 당일 단일판매ㆍ공급계약체결 1건 · 직전일 임원ㆍ주요주주특정증권등소유상황보고서 1건");
  });

  it("고유번호가 없으면 부르지 않고, 실패는 조회 실패로 남긴다", async () => {
    const { f, calls } = fakeFetch();
    const none = await fetchDisclosureTag("005935", "20261130", "20261127", f);
    expect(calls).toEqual([]);
    expect(disclosureLabel(none)).toBe("공시: 조회 불가(DART 고유번호 없음)");
    const boom = vi.fn(async () => ({ ok: false, status: 500 }) as Response) as unknown as typeof fetch;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(disclosureLabel(await fetchDisclosureTag("263860", "20261130", "20261127", boom))).toBe("공시: 조회 실패");
    expect(disclosureLabel({ checkedAt: "", today: "20261130", prev: "20261127", status: "ok", items: [] })).toBe("공시: 없음");
  });

  it("관찰 카운터 한 줄", () => {
    const rows = [
      { date: "20261125", name: "지니언스", classification: "normal" },
      { date: "20261126", name: "안랩", classification: "normal" },
      { date: "20261127", name: "안랩", classification: "aggressive" },
      { date: "20261130", name: "지니언스", classification: "aggressive" },
    ];
    expect(observationLine(rows, "20261130")).toBe("[Observation] 35-A n=4/30 (정석 2, 공격형 2) 오늘: 지니언스(공격형)");
    expect(observationLine(rows, "20261201")).toMatch(/오늘: 없음$/);
  });
});
