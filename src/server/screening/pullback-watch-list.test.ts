import { beforeEach, describe, expect, it, vi } from "vitest";

// 재돌파 대기 목록 읽기(48). 테이블별 가짜 행으로 마지막 포착·손절·꼬리표·이력이 맞게 붙는지, 읽기만 하는지 본다.
const h = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, writes: [] as string[], kis: vi.fn(), calendar: [] as string[], failTable: "", failPage: null as { table: string; from: number } | null }));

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
      let page: [number, number] | null = null;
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
        range: (a: number, b: number) => ((page = [a, b]), q),
        insert: write("insert"),
        update: write("update"),
        upsert: write("upsert"),
        delete: write("delete"),
        // PostgREST 처럼 range 가 없으면 응답은 1,000행에서 잘린다(max-rows)
        then: (resolve: (v: unknown) => void) =>
          resolve(
            table === h.failTable || (h.failPage?.table === table && page?.[0] === h.failPage.from)
              ? { data: null, error: { message: "timeout" } }
              : { data: page ? rows.slice(page[0], page[1] + 1) : rows.slice(0, Math.min(lim, 1000)), error: null }
          ),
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
    h.failTable = "";
    h.failPage = null;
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
      pullback_events: [
        { symbol: "000001", rally_id: "20261120-20261123", type: "level_touch_23.6", date: "20261201" },
        // 000002 는 저장 실행이 11-30 box_break(기준가 = 그 전날까지 박스 상단 1060)를 기록했다
        { symbol: "000002", rally_id: "20261113-20261120", type: "box_break", date: "20261130", price: 1060 },
      ],
      // 박스용 저장 종가(55). 000001 고점 11-23 → 박스는 11-25 부터, 000002 고점 11-20 → 11-24 부터
      // 000001 은 같은 날 발굴일별 행이 둘(12-04), 종가가 같아 하나로 본다
      stock_trajectory: [
        ...[["20261123", 1190], ["20261124", 1150], ["20261125", 1100], ["20261126", 1095], ["20261127", 1090], ["20261130", 1095], ["20261201", 1090], ["20261202", 1080], ["20261203", 1070]].map(
          ([d, c]) => ({ symbol: "000001", discovery_date: "20261120", trade_date: d, close: c, created_at: `${d}T06:42:00Z` })
        ),
        { symbol: "000001", discovery_date: "20261120", trade_date: "20261204", close: 1060, created_at: "2026-12-04T06:41:30Z" },
        { symbol: "000001", discovery_date: "20261201", trade_date: "20261204", close: 1060, created_at: "2026-12-04T06:42:10Z" },
        ...[["20261123", 1150], ["20261124", 1060], ["20261125", 1050], ["20261126", 1050], ["20261127", 1045], ["20261130", 1090], ["20261201", 1080], ["20261202", 1070], ["20261204", 1040]].map(
          ([d, c]) => ({ symbol: "000002", discovery_date: "20261120", trade_date: d, close: c, created_at: `${d}T06:42:00Z` })
        ),
      ],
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
    // 박스는 기준일 전날까지(57): 11-25~12-03 저장 종가 7일, 상단 1100·하단 1070. 오늘(12-04) 1060 은 비교에만 쓴다
    expect({ boxStatus: a.boxStatus, boxHigh: a.boxHigh, boxLow: a.boxLow, boxDays: a.boxDays, boxBreakToday: a.boxBreakToday, peakBreak: a.peakBreak }).toEqual({ boxStatus: "ok", boxHigh: 1100, boxLow: 1070, boxDays: 7, boxBreakToday: false, peakBreak: 1100 });
    expect(a.triggers).toMatchObject({ peakBreak: 1100, rebound: 1050 });
    // B = 1000 + 50 = 1050 < 고점 돌파가 1100. 손절가 = 박스 하단
    expect(a.stopLoss).toMatchObject({ price: 1070, bHidden: false, wide: false });
    expect(a.stopLoss!.vsBox).toBeCloseTo((1070 / 1100 - 1) * 100, 6);
    expect(a.tags).toEqual(["falling"]);
    expect(a.group).toBe("caution");
    expect(a.recent.map((x) => x.date)).toEqual(["20261130", "20261201", "20261202", "20261203", "20261204"]);

    expect(b.lastCapture).toEqual({ date: "20261120", price: null, classification: "exclude" });
    expect(b.peakDays).toBe(10);
    // 000002 는 11-30 box_break 사건(기준가 1060)이 저장돼 있다. 상단 = 사건 기준가, 하단 = 11-24~11-27(B 전날) 최저 1045 로 고정 —
    // 그 뒤 12-03 저장 없음은 고정 박스와 무관하다. 오늘 1040 은 하단 아래(박스 하단 이탈)이고 대기로 돌아가지 않는다(57-C)
    expect({ boxStatus: b.boxStatus, boxHigh: b.boxHigh, boxLow: b.boxLow, boxDays: b.boxDays, boxBreakToday: b.boxBreakToday, boxBreak: b.boxBreak }).toEqual({ boxStatus: "ok", boxHigh: 1060, boxLow: 1045, boxDays: 4, boxBreakToday: false, boxBreak: { date: "20261130", days: 4, position: "below" } });
    expect(b.close).toBeLessThanOrEqual(b.boxHigh!);
    expect(b.stopLoss).toMatchObject({ price: 1045 });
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
      prevReady: 1,
      prevCaution: 2, // 000004·000005 는 상승 구간 행이 없어 박스를 잡을 수 없다 → 주의(55, 옛 규칙에서는 대기)
      newCount: 1,
      dropped: [
        { symbol: "000004", name: "종목000004", prevGroup: "caution", reason: "broken" },
        { symbol: "000005", name: "종목000005", prevGroup: "caution", reason: "out_of_window" },
      ],
    });
  });

  it("오늘 종가는 박스에 들어가지 않는다 — 크게 떨어져도 하단·손절가는 전날까지 값(57)", async () => {
    h.tables.pullback_watch = h.tables.pullback_watch.map((r) =>
      r.symbol === "000001" && r.date === "20261130" ? { ...r, close: 1085 } : r.symbol === "000001" && r.date === "20261204" ? { ...r, close: 950 } : r
    );
    h.tables.stock_trajectory = h.tables.stock_trajectory.map((r) => (r.symbol === "000001" && r.trade_date === "20261204" ? { ...r, close: 950 } : r));
    const r = await getPullbackWatchList();
    const a = r.items.find((i) => i.symbol === "000001")!;
    expect({ boxHigh: a.boxHigh, boxLow: a.boxLow, boxBreakToday: a.boxBreakToday }).toEqual({ boxHigh: 1100, boxLow: 1070, boxBreakToday: false });
    expect(a.stopLoss).toMatchObject({ price: 1070, wide: false });
    expect(a.prevGroup).toBe("ready");
  });

  it("매일 최고 종가를 갱신해도 저장된 사건(B) 이후 상단은 사건 기준가로 고정, 대기 제외, 돌파 후 N거래일(57-C)", async () => {
    // 000001: 박스 구간 11-25 부터 종가가 매일 10씩 오른다(고점 1200 아래라 상태는 pullback). 11-30 이 첫 돌파(B)
    const rising = ["20261125", "20261126", "20261127", "20261130", "20261201", "20261202", "20261203", "20261204"];
    h.tables.stock_trajectory = [
      ...h.tables.stock_trajectory.filter((r) => r.symbol !== "000001" || !rising.includes(r.trade_date)),
      ...rising.map((d, i) => ({ symbol: "000001", discovery_date: "20261120", trade_date: d, close: 1000 + i * 10, created_at: `${d}T06:42:00Z` })),
    ];
    h.tables.pullback_watch = h.tables.pullback_watch.map((r) =>
      r.symbol === "000001" && rising.includes(r.date) ? { ...r, close: 1000 + rising.indexOf(r.date) * 10 } : r
    );
    h.tables.pullback_events.push({ symbol: "000001", rally_id: "20261120-20261123", type: "box_break", date: "20261130", price: 1020 });
    const r = await getPullbackWatchList();
    const a = r.items.find((i) => i.symbol === "000001")!;
    // 12-04 기준: B=11-30, 박스는 11-25~11-27 로 고정(상단 1020 = 그 box_break 기준가). 오늘 종가 1070 과 다르다
    expect({ boxHigh: a.boxHigh, boxLow: a.boxLow, boxDays: a.boxDays, boxBreakToday: a.boxBreakToday, boxBreak: a.boxBreak }).toEqual({ boxHigh: 1020, boxLow: 1000, boxDays: 3, boxBreakToday: false, boxBreak: { date: "20261130", days: 4, position: "above" } });
    expect(a.close).toBe(1070);
    expect(a.stopLoss).toMatchObject({ price: 1000 });
    expect(a.group).toBe("caution");
    const { firstBoxBreak, closesByDate } = await import("@/lib/screening/pullback");
    const brk = firstBoxBreak(closesByDate(h.tables.stock_trajectory.filter((x) => x.symbol === "000001")).closes, D, "20261123", "20261204");
    expect(brk).toMatchObject({ status: "break", date: "20261130", boxHigh: a.boxHigh });
    const { splitWatchGroups } = await import("@/lib/screening/pullback");
    const groups = splitWatchGroups(r.items);
    expect(groups.ready.map((i) => i.symbol)).not.toContain("000001");
    expect(groups.caution[0].symbol).toBe("000001");
    // 전날(12-03)도 같은 규칙: B 이후라 그날도 주의
    expect(a.prevGroup).toBe("caution");
  });

  it.each([
    [1110, "above"],
    [1100, "inside"],
    [1090, "inside"],
    [1060, "below"],
  ] as const)("B 이후 오늘 종가 %i → %s — 상단·하단은 그대로, 대기로 돌아가지 않는다(57-C)", async (close, position) => {
    // 000001: 11-30 종가 1110 이 상단 1100 첫 돌파(사건 기준가 1100). 하단 = 11-25~11-27 최저 1090
    h.tables.stock_trajectory = h.tables.stock_trajectory.map((x) =>
      x.symbol === "000001" && x.trade_date === "20261130" ? { ...x, close: 1110 } : x.symbol === "000001" && x.trade_date === "20261204" ? { ...x, close } : x
    );
    h.tables.pullback_watch = h.tables.pullback_watch.map((r) => (r.symbol === "000001" && r.date === "20261204" ? { ...r, close } : r));
    h.tables.pullback_events.push({ symbol: "000001", rally_id: "20261120-20261123", type: "box_break", date: "20261130", price: 1100 });
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    expect({ boxHigh: a.boxHigh, boxLow: a.boxLow, boxBreak: a.boxBreak, group: a.group }).toEqual({ boxHigh: 1100, boxLow: 1090, boxBreak: { date: "20261130", days: 4, position }, group: "caution" });
    expect(a.stopLoss).toMatchObject({ price: 1090 });
    expect(h.writes).toEqual([]); // 목록은 사건을 쓰지 않는다
  });

  it("과거 종가가 사건 뒤에 바뀌어도 상단은 저장된 사건 기준가, B 는 사건 날짜 그대로(57-C)", async () => {
    // 사건: 11-30, 기준가 1100. 그 뒤 11-26 종가가 1120 으로 정정돼 다시 계산하면 11-30 은 돌파가 아니게 된다
    h.tables.stock_trajectory = h.tables.stock_trajectory.map((x) =>
      x.symbol === "000001" && x.trade_date === "20261130" ? { ...x, close: 1110 } : x.symbol === "000001" && x.trade_date === "20261126" ? { ...x, close: 1120 } : x
    );
    h.tables.pullback_events.push({ symbol: "000001", rally_id: "20261120-20261123", type: "box_break", date: "20261130", price: 1100 });
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    expect({ boxHigh: a.boxHigh, boxLow: a.boxLow, boxBreak: a.boxBreak }).toEqual({ boxHigh: 1100, boxLow: 1090, boxBreak: { date: "20261130", days: 4, position: "below" } });
  });

  it("사건 날짜가 기준일 뒤면 그날 기준으로는 돌파가 아니다 — 전날 묶음은 사건 전 규칙(57-C)", async () => {
    // 오늘(12-04) 사건. 전날(12-03) 평가에는 쓰지 않는다
    h.tables.pullback_watch = h.tables.pullback_watch.map((r) => (r.symbol === "000001" && r.date === "20261130" ? { ...r, close: 1085 } : r));
    h.tables.stock_trajectory = h.tables.stock_trajectory.map((x) => (x.symbol === "000001" && x.trade_date === "20261204" ? { ...x, close: 1110 } : x));
    h.tables.pullback_watch = h.tables.pullback_watch.map((r) => (r.symbol === "000001" && r.date === "20261204" ? { ...r, close: 1110 } : r));
    h.tables.pullback_events.push({ symbol: "000001", rally_id: "20261120-20261123", type: "box_break", date: "20261204", price: 1100 });
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    expect({ boxHigh: a.boxHigh, boxBreakToday: a.boxBreakToday, boxBreak: a.boxBreak, group: a.group }).toEqual({ boxHigh: 1100, boxBreakToday: true, boxBreak: { date: "20261204", days: 0, position: "above" }, group: "caution" });
    expect(a.prevGroup).toBe("ready");
  });

  it("종가가 상단을 넘었는데 저장된 사건이 없으면 돌파가 아니라 돌파 확인 안 됨 — 대기에서 빠지고 박스는 기준일 전날까지(57-C)", async () => {
    h.tables.stock_trajectory = h.tables.stock_trajectory.map((x) => (x.symbol === "000001" && x.trade_date === "20261204" ? { ...x, close: 1110 } : x));
    h.tables.pullback_watch = h.tables.pullback_watch.map((r) => (r.symbol === "000001" && r.date === "20261204" ? { ...r, close: 1110 } : r));
    const r = await getPullbackWatchList();
    const a = r.items.find((i) => i.symbol === "000001")!;
    expect({ boxStatus: a.boxStatus, boxHigh: a.boxHigh, boxLow: a.boxLow, boxBreak: a.boxBreak, boxBreakToday: a.boxBreakToday, boxBreakUnconfirmed: a.boxBreakUnconfirmed, group: a.group }).toEqual({
      boxStatus: "ok", boxHigh: 1100, boxLow: 1070, boxBreak: null, boxBreakToday: false, boxBreakUnconfirmed: true, group: "caution",
    });
    const { splitWatchGroups } = await import("@/lib/screening/pullback");
    expect(splitWatchGroups(r.items).ready.map((i) => i.symbol)).not.toContain("000001");
  });

  it("고정 하단을 구할 수 없으면(B 전날까지 종가 누락) 상단은 사건 기준가로 두고 하단·손절가는 보류(57-C)", async () => {
    h.tables.stock_trajectory = h.tables.stock_trajectory.filter((x) => !(x.symbol === "000001" && x.trade_date === "20261126"));
    h.tables.pullback_events.push({ symbol: "000001", rally_id: "20261120-20261123", type: "box_break", date: "20261130", price: 1100 });
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    expect({ boxStatus: a.boxStatus, boxHigh: a.boxHigh, boxLow: a.boxLow, stopLoss: a.stopLoss, boxBreak: a.boxBreak, group: a.group }).toEqual({
      boxStatus: "incomplete", boxHigh: 1100, boxLow: null, stopLoss: null, boxBreak: { date: "20261130", days: 4, position: null }, group: "caution",
    });
  });

  // 000002 의 실제 사건(11-30) 앞에 정렬되는 다른 구간 box_break 1,000행 — 실제 사건은 두 번째 페이지에 있다
  const fillBoxEvents = () => {
    h.tables.pullback_events.unshift(
      ...Array.from({ length: 1000 }, (_, i) => ({ symbol: "000002", rally_id: `1${String(i).padStart(7, "0")}-x`, type: "box_break", date: "20250101", price: 1 }))
    );
  };

  it("box_break 사건이 응답 상한(1,000행)을 넘어도 다음 페이지까지 읽어 돌파를 놓치지 않는다(57-C 리뷰 P1)", async () => {
    fillBoxEvents();
    const r = await getPullbackWatchList();
    expect(r.boxError).toBeUndefined();
    const b = r.items.find((i) => i.symbol === "000002")!;
    expect({ boxHigh: b.boxHigh, boxBreak: b.boxBreak, group: b.group }).toEqual({ boxHigh: 1060, boxBreak: { date: "20261130", days: 4, position: "below" }, group: "caution" });
  });

  it("box_break 사건 둘째 페이지 조회가 실패하면 첫 페이지만 쓰지 않고 boxError — 대기로 들어가지 않는다(57-C 리뷰 P1)", async () => {
    fillBoxEvents();
    h.failPage = { table: "pullback_events", from: 1000 };
    const r = await getPullbackWatchList();
    expect(r.boxError).toMatch(/^box_events_query_failed/);
    expect(r.items.every((i) => i.boxStatus === "unavailable" && i.boxBreak === null && i.group === "caution")).toBe(true);
    expect(r.change).toBeNull();
  });

  it("box_break 사건 조회 실패는 boxError — 박스 unavailable, 돌파로 판단하지 않는다(57-C)", async () => {
    h.failTable = "pullback_events";
    const r = await getPullbackWatchList();
    expect(r.boxError).toMatch(/^box_events_query_failed/);
    expect(r.items.every((i) => i.boxStatus === "unavailable" && i.boxBreak === null && !i.boxBreakUnconfirmed && i.group === "caution")).toBe(true);
    expect(r.change).toBeNull();
  });

  it("고점을 갱신한 새 상승 구간은 박스·첫 돌파를 처음부터 다시 찾는다(57-B)", async () => {
    // 000001 의 옛 구간(고점 11-23)에서는 11-30 이 돌파지만, 오늘 행은 새 구간(고점 11-27)을 가리킨다
    h.tables.stock_trajectory = h.tables.stock_trajectory.map((x) => (x.symbol === "000001" && x.trade_date === "20261130" ? { ...x, close: 1110 } : x));
    h.tables.pullback_events.push({ symbol: "000001", rally_id: "20261120-20261123", type: "box_break", date: "20261130", price: 1100 });
    h.tables.pullback_rallies.push({ symbol: "000001", rally_id: "20261124-20261127", atr20: 50, start_date: "20261124", peak_date: "20261127", start_low: 900, peak: 1250 });
    h.tables.pullback_watch = h.tables.pullback_watch.map((r) => (r.symbol === "000001" && r.date === "20261204" ? { ...r, rally_id: "20261124-20261127" } : r));
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    // 새 박스: 고점 11-27 +2 = 12-01 부터 전날(12-03)까지 1090·1080·1070. 첫 돌파 없음
    expect({ boxHigh: a.boxHigh, boxLow: a.boxLow, boxDays: a.boxDays, boxBreak: a.boxBreak }).toEqual({ boxHigh: 1090, boxLow: 1070, boxDays: 3, boxBreak: null });
  });

  it("감시 저장 뒤 궤적 종가가 바뀌어 pullback_watch.close 와 다르면 보류 — 표시 종가는 궤적 종가(57-B)", async () => {
    h.tables.stock_trajectory = h.tables.stock_trajectory.map((x) => (x.symbol === "000001" && x.trade_date === "20261204" ? { ...x, close: 1101 } : x));
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    expect({ boxStatus: a.boxStatus, boxHigh: a.boxHigh, boxBreak: a.boxBreak, boxBreakToday: a.boxBreakToday, boxBreakUnconfirmed: a.boxBreakUnconfirmed, stopLoss: a.stopLoss, group: a.group }).toEqual({ boxStatus: "incomplete", boxHigh: null, boxBreak: null, boxBreakToday: false, boxBreakUnconfirmed: false, stopLoss: null, group: "caution" });
    expect(a.close).toBe(1101);
  });

  it("오늘 저장 종가가 없으면 돌파 여부를 알 수 없어 보류(incomplete)", async () => {
    h.tables.stock_trajectory = h.tables.stock_trajectory.filter((r) => r.symbol !== "000001" || r.trade_date !== "20261204");
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    expect({ boxStatus: a.boxStatus, boxBreakToday: a.boxBreakToday, stopLoss: a.stopLoss, group: a.group }).toEqual({ boxStatus: "incomplete", boxBreakToday: false, stopLoss: null, group: "caution" });
  });

  it("구간 거래일은 3일이 넘는데 저장 종가가 2일뿐이면 형성 중이 아니라 보류(incomplete) → 손절 없음, 주의", async () => {
    h.tables.stock_trajectory = h.tables.stock_trajectory.filter((r) => r.symbol !== "000002" || r.trade_date < "20261126");
    const r = await getPullbackWatchList();
    const b = r.items.find((i) => i.symbol === "000002")!;
    // 000002 는 11-30 사건이 있어 상단은 사건 기준가로 남고, 하단(B 전날까지)만 보류된다(57-C)
    expect({ boxStatus: b.boxStatus, boxHigh: b.boxHigh, boxLow: b.boxLow, boxDays: b.boxDays, stopLoss: b.stopLoss }).toEqual({ boxStatus: "incomplete", boxHigh: 1060, boxLow: null, boxDays: 2, stopLoss: null });
    expect(b.peakBreak).toBe(1100);
    expect(b.group).toBe("caution");
  });

  it("같은 날 발굴일별 종가가 다르면 그날을 빼 박스를 보류한다(늦게 기록된 행을 믿지 않는다)", async () => {
    h.tables.stock_trajectory = h.tables.stock_trajectory.map((r) =>
      r.symbol === "000001" && r.trade_date === "20261204" && r.discovery_date === "20261201" ? { ...r, close: 1065 } : r
    );
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    expect(a.boxStatus).toBe("incomplete");
    expect(a.stopLoss).toBeNull();
    expect(a.group).toBe("caution");
  });

  it("종가 조회 실패는 형성 중이 아니라 unavailable — boxError 를 주고 전날 비교(change·prevGroup)를 하지 않는다", async () => {
    h.failTable = "stock_trajectory";
    const r = await getPullbackWatchList();
    expect(r.boxError).toMatch(/^closes_query_failed/);
    expect(r.items.every((i) => i.boxStatus === "unavailable" && i.stopLoss === null && i.group === "caution")).toBe(true);
    expect(r.change).toBeNull();
    expect(r.items.every((i) => i.prevGroup === undefined)).toBe(true);
  });

  it("달력에 기준일이 없으면(달력 조회 실패 포함) boxError calendar_unavailable", async () => {
    h.calendar = D.filter((d) => d !== "20261204");
    const r = await getPullbackWatchList();
    expect(r.boxError).toBe("calendar_unavailable");
    expect(r.change).toBeNull();
  });

  it("최근 사건: 고점 갱신일에 갱신 전 구간에 붙은 사건도 보이고, 같은 날이면 우선순위로 하나(55 리뷰)", async () => {
    // 000001 의 지금 구간(20261120-20261123) 고점은 11-23. 갱신 전 구간 행은 11-23 에 rebreak·box_break 가 났다
    h.tables.pullback_events = [
      { symbol: "000001", rally_id: "20261113-20261118", type: "level_touch_23.6", date: "20261120" },
      { symbol: "000001", rally_id: "20261113-20261118", type: "box_break", date: "20261123" },
      { symbol: "000001", rally_id: "20261113-20261118", type: "rebreak", date: "20261123" },
    ];
    const a = (await getPullbackWatchList()).items.find((i) => i.symbol === "000001")!;
    expect(a.latestEvent).toEqual({ type: "rebreak", date: "20261123" });
  });
});
