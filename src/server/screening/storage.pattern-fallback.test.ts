import { beforeEach, describe, expect, it, vi } from "vitest";

// 마이그레이션 020 적용 전: entry_pattern·pattern_detail 컬럼이 없다.
// 저장은 그날 행을 지운 뒤 넣으므로, 새 컬럼 때문에 insert 가 실패하면 그날 저장분이 사라진다 → 두 컬럼만 빼고 다시 넣어야 한다.
const db = vi.hoisted(() => ({
  hasPatternColumns: false,
  inserts: [] as any[][],
  selects: [] as string[],
}));

vi.mock("@/server/kis/config", () => ({ kisConfig: { upstashUrl: "", upstashToken: "" } }));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const q: any = {
        upsert: async () => ({ error: null }),
        delete: () => q,
        eq: () => q,
        in: () => q,
        select: (cols: string) => {
          if (table === "overnight_screening_records") db.selects.push(cols);
          return q;
        },
        insert: async (rows: any[]) => {
          db.inserts.push(rows);
          if (!db.hasPatternColumns && rows.some((r) => "entry_pattern" in r)) {
            return { error: { code: "PGRST204", message: "Could not find the 'entry_pattern' column of 'overnight_screening_items' in the schema cache" } };
          }
          return { error: null };
        },
        maybeSingle: async () => {
          const last = db.selects[db.selects.length - 1];
          if (!db.hasPatternColumns && last.includes("entry_pattern")) {
            return { data: null, error: { code: "42703", message: "column overnight_screening_items_1.entry_pattern does not exist" } };
          }
          const extra = db.hasPatternColumns ? { entry_pattern: "surge", pattern_detail: { bigCandleIndex: 1 } } : {};
          return {
            data: {
              date: "20261124",
              reduce_weight: false,
              kosdaq_value: 800,
              items: [{ symbol: "000001", name: "가", classification: "normal", entry_close: 1000, reasons: [], ...extra }],
            },
            error: null,
          };
        },
        then: (resolve: (v: unknown) => void) => resolve({ data: [], error: null }),
      };
      return q;
    },
  }),
}));

import { getScreeningResult, isMissingPatternColumnError, saveScreeningResult } from "./storage";

const record = {
  date: "20261124",
  reduceWeight: false,
  kosdaqValue: 800,
  items: [{ symbol: "000001", name: "가", classification: "normal" as const, entryClose: 1000, reasons: [], entryPattern: "surge", patternDetail: { bigCandleIndex: 1 } }],
};

describe("entry_pattern 컬럼이 없을 때(020 미적용)", () => {
  beforeEach(() => {
    db.inserts = [];
    db.selects = [];
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("insert 가 컬럼 없음으로 실패하면 두 컬럼만 빼고 다시 넣고, 저장 성공으로 본다", async () => {
    db.hasPatternColumns = false;
    const { supabaseSaved } = await saveScreeningResult(record);
    expect(supabaseSaved).toBe(true);
    expect(db.inserts).toHaveLength(2);
    expect(db.inserts[0][0]).toMatchObject({ entry_pattern: "surge", pattern_detail: { bigCandleIndex: 1 } });
    expect("entry_pattern" in db.inserts[1][0]).toBe(false);
    expect("pattern_detail" in db.inserts[1][0]).toBe(false);
    expect(db.inserts[1][0]).toMatchObject({ symbol: "000001", classification: "normal" });
  });

  it("컬럼이 있으면 한 번에 넣는다", async () => {
    db.hasPatternColumns = true;
    await saveScreeningResult(record);
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0][0]).toMatchObject({ entry_pattern: "surge" });
  });

  it("조회도 컬럼 없음이면 두 컬럼 없이 다시 읽는다", async () => {
    db.hasPatternColumns = false;
    const r = await getScreeningResult("20261124");
    expect(db.selects).toHaveLength(2);
    expect(db.selects[1]).not.toContain("entry_pattern");
    expect(r?.items[0]).toMatchObject({ symbol: "000001", entryPattern: null, patternDetail: null });
  });

  it("컬럼이 있으면 값을 읽어 온다", async () => {
    db.hasPatternColumns = true;
    const r = await getScreeningResult("20261124");
    expect(db.selects).toHaveLength(1);
    expect(r?.items[0]).toMatchObject({ entryPattern: "surge", patternDetail: { bigCandleIndex: 1 } });
  });

  it("다른 오류는 컬럼 없음으로 보지 않는다", () => {
    expect(isMissingPatternColumnError({ code: "23505", message: "duplicate key value" })).toBe(false);
    expect(isMissingPatternColumnError({ code: "PGRST204", message: "Could not find the 'trend' column" })).toBe(false);
    expect(isMissingPatternColumnError(null)).toBe(false);
  });
});
