import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ items: [] as any[], fail: false }));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      const q: any = {
        select: () => q, in: () => q, lt: () => q, gte: () => q, lte: () => q, order: () => q,
        then(resolve: (v: unknown) => void) {
          if (h.fail) return resolve({ data: null, error: new Error("db down") });
          if (table === "trading_calendar") return resolve({ data: [{ trade_date: "20261118" }, { trade_date: "20261119" }], error: null });
          return resolve({ data: h.items, error: null });
        },
      };
      return q;
    },
  }),
}));
vi.mock("@/server/kis/rest-client", () => ({ getDomesticStockDailyAdjustedRecent: vi.fn() }));
vi.mock("@/server/screening/rate-limit-retry", () => ({ withRateLimitRetry: (f: () => unknown) => f() }));

import { getRecaptureInfo } from "./recapture";

const item = (symbol: string, date: string, entry_close: number, classification = "exclude") => ({ symbol, date, entry_close, classification, reasons: [] });

describe("getRecaptureInfo — 첫 포착 이후 맥락(41)", () => {
  beforeEach(() => {
    h.fail = false;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("직전 포착과 첫 포착·순번을 함께 준다", async () => {
    h.items = [item("263860", "20261118", 38450, "aggressive"), item("263860", "20261112", 31350)]; // 최신순
    const r = await getRecaptureInfo(["263860", "000001"], "20261119");
    expect(r["263860"]).toMatchObject({
      kind: "recapture", prevDate: "20261118", prevClassification: "aggressive", tradingDaysAgo: 1,
      history: { firstDate: "20261112", firstPrice: 31350, basePrice: 31350, captureCount: 3 },
    });
    expect(r["000001"]).toEqual({ kind: "first" });
  });

  it("병합 전 첫 포착가는 병합 비율로 옮긴다(018000, 11/04 5:1)", async () => {
    h.items = [item("018000", "20261102", 1000)];
    const r = await getRecaptureInfo(["018000"], "20261119");
    expect(r["018000"]).toMatchObject({ history: { firstPrice: 1000, basePrice: 5000 } });
  });

  it("비율을 모르는 자본변동이 끼면 기준가를 만들지 않는다(207940, 10/02)", async () => {
    h.items = [item("207940", "20260901", 1000)];
    const r = await getRecaptureInfo(["207940"], "20261119");
    expect(r["207940"]).toMatchObject({ history: { firstPrice: 1000, basePrice: null } });
  });

  it("조회가 실패하면 빈 맵", async () => {
    h.fail = true;
    expect(await getRecaptureInfo(["263860"], "20261119")).toEqual({});
  });
});
