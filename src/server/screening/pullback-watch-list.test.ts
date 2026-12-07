import { beforeEach, describe, expect, it, vi } from "vitest";

// 재돌파 대기 목록 읽기(48). 테이블별 가짜 행으로 마지막 포착·손절·꼬리표·이력이 맞게 붙는지, 읽기만 하는지 본다.
const h = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, writes: [] as string[], kis: vi.fn(), calendar: [] as string[] }));

vi.mock("@/server/kis/rest-client", () => ({ getDomesticStockDailyAdjustedRecent: h.kis }));
vi.mock("@/server/screening/storage", () => ({ formatKSTDateCompact: () => "20261204" }));
vi.mock("@/server/screening/trading-calendar", () => ({
  getTradingDaysBetween: async (from: string, to: string) => h.calendar.filter((d) => d >= from && d <= to),
}));
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseAdmin: () => ({
    from(table: string) {
      let rows = [...(h.tables[table] ?? [])];
      let lim = Infinity;
      const write = (m: string) => async () => (h.writes.push(`${table}.${m}`), { error: null });
      const q: any = {
        select: () => q,
        eq: (c: string, v: string) => ((rows = rows.filter((r) => r[c] === v)), q),
        in: (c: string, vs: string[]) => ((rows = rows.filter((r) => vs.includes(r[c]))), q),
        gte: (c: string, v: string) => ((rows = rows.filter((r) => r[c] >= v)), q),
        lt: (c: string, v: string) => ((rows = rows.filter((r) => r[c] < v)), q),
        lte: (c: string, v: string) => ((rows = rows.filter((r) => r[c] <= v)), q),
        order: (c: string, o?: { ascending?: boolean }) => ((rows = rows.sort((a, b) => (o?.ascending === false ? -1 : 1) * String(a[c]).localeCompare(String(b[c])))), q),
        limit: (n: number) => ((lim = n), q),
        insert: write("insert"),
        update: write("update"),
        upsert: write("upsert"),
        delete: write("delete"),
        then: (resolve: (v: unknown) => void) => resolve({ data: rows.slice(0, lim), error: null }),
      };
      return q;
    },
  }),
}));

import { getPullbackWatchList } from "./pullback-run";

const D = ["20261120", "20261123", "20261124", "20261125", "20261126", "20261127", "20261130", "20261201", "20261202", "20261203", "20261204"];
const watch = (date: string, symbol: string, close: number, over: object = {}) => ({
  date, symbol, name: `종목${symbol}`, last_capture_date: "20261120", rally_id: "20261120-20261123", state: "pullback",
  depth: 0.3, atr_multiple: 4, fib_prices: {}, pullback_high: 1100, pullback_low: 1000, close, ...over,
});

describe("getPullbackWatchList (48)", () => {
  beforeEach(() => {
    h.writes = [];
    h.calendar = D;
    h.tables = {
      pullback_watch: [
        // 000001: 최근 저장일 4개 연속 하락, 고점 11-23 → 12-04 는 9거래일 뒤, 포착 11-20 → 10거래일
        ...["20261201", "20261202", "20261203", "20261204"].map((d, i) => watch(d, "000001", 1090 - i * 10)),
        watch("20261130", "000001", 1095),
        // 000002: 12-03 저장 없음 → 하락 사슬이 끊긴다. 고점 11-20 → 10거래일(장기 횡보)
        ...["20261130", "20261201", "20261202"].map((d, i) => watch(d, "000002", 1090 - i * 10, { rally_id: "20261113-20261120" })),
        watch("20261204", "000002", 1040, { rally_id: "20261113-20261120" }),
        // rally 상태는 목록에서 빠진다
        watch("20261204", "000003", 1000, { state: "rally" }),
        // 전날(12-03) 목록에 있다가 빠진 종목: 오늘 broken / 오늘 행 없음(포착 창 밖)
        watch("20261203", "000004", 900),
        watch("20261204", "000004", 800, { state: "broken" }),
        watch("20261203", "000005", 900, { state: "deep" }),
      ],
      pullback_rallies: [
        { symbol: "000001", rally_id: "20261120-20261123", atr20: 50, start_date: "20261120", peak_date: "20261123", start_low: 900, peak: 1200 },
        { symbol: "000002", rally_id: "20261113-20261120", atr20: 200, start_date: "20261113", peak_date: "20261120", start_low: 800, peak: 1200 },
      ],
      pullback_events: [{ symbol: "000001", rally_id: "20261120-20261123", type: "level_touch_23.6", date: "20261201" }],
      overnight_screening_items: [
        { symbol: "000001", date: "20261120", entry_close: 1150, classification: "aggressive" },
        { symbol: "000002", date: "20261120", entry_close: 0, classification: "exclude" },
      ],
    };
  });

  it("읽기만 한다 — 쓰기·KIS 를 부르지 않는다", async () => {
    await getPullbackWatchList();
    expect(h.writes).toEqual([]);
    expect(h.kis).not.toHaveBeenCalled();
  });

  it("마지막 포착·상승 구간·손절·꼬리표·이력을 붙인다", async () => {
    const r = await getPullbackWatchList();
    expect(r.date).toBe("20261204");
    expect(r.items.map((i) => i.symbol)).toEqual(["000001", "000002"]);
    const [a, b] = r.items;

    expect(a.lastCapture).toEqual({ date: "20261120", price: 1150, classification: "aggressive" });
    expect(a.rally).toEqual({ startDate: "20261120", peakDate: "20261123", startLow: 900, peak: 1200 });
    expect(a.peakDays).toBe(9);
    expect(a.captureDays).toBe(10);
    // B = 1000 + 50 = 1050 < A = 1100
    expect(a.stopLoss).toMatchObject({ price: 1000, bHidden: false, wide: false });
    expect(a.stopLoss!.vsA).toBeCloseTo((1000 / 1100 - 1) * 100, 6);
    expect(a.tags).toEqual(["falling"]);
    expect(a.group).toBe("caution");
    expect(a.recent.map((x) => x.date)).toEqual(["20261130", "20261201", "20261202", "20261203", "20261204"]);

    expect(b.lastCapture).toEqual({ date: "20261120", price: null, classification: "exclude" });
    expect(b.peakDays).toBe(10);
    // B = 1000 + 200 = 1200 ≥ A = 1100 → B 숨김
    expect(b.stopLoss).toMatchObject({ bHidden: true, vsB: null });
    expect(b.tags).toEqual(["long_sideways"]);
    expect(b.group).toBe("caution");
    expect(b.recent.map((x) => x.date)).toEqual(["20261130", "20261201", "20261202", "20261204"]);
  });

  it("직전 저장일 대비 변화: 전날 묶음, 새로 들어온 종목, 빠진 종목과 이유", async () => {
    // 000001 을 전날 대기로 만든다: 11-30 종가를 낮춰 12-03 기준으로는 3연속 하락이 아니게(오늘은 하락 지속)
    h.tables.pullback_watch = h.tables.pullback_watch.map((r) => (r.symbol === "000001" && r.date === "20261130" ? { ...r, close: 1085 } : r));
    const r = await getPullbackWatchList();
    const [a, b] = r.items;
    expect(a.prevGroup).toBe("ready");
    expect(a.group).toBe("caution");
    // 000002 는 12-03 에 행이 없어 새로 들어온 종목
    expect(b.prevGroup).toBeNull();
    expect(r.change).toEqual({
      prevDate: "20261203",
      prevReady: 3, // 000004·000005 는 상승 구간 행이 없어 손절 정보가 없고 꼬리표도 없어 대기로 셈
      prevCaution: 0,
      newCount: 1,
      dropped: [
        { symbol: "000004", name: "종목000004", prevGroup: "ready", reason: "broken" },
        { symbol: "000005", name: "종목000005", prevGroup: "ready", reason: "out_of_window" },
      ],
    });
  });
});
